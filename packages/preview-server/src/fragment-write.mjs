import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  assertNoSessionAssetUrl,
  materializedFragmentPlan,
  patchFragmentSourceText,
  withoutFragmentRootTiming,
} from '../../overlay-runtime/src/fragment-source-write.mjs';
import { resolveProjectAssetPathSync } from '../../asset-resolver/src/shell-reference-sync.mjs';
import { applyElementOverrides } from '../../overlay-runtime/src/parts.mjs';
import { rewriteFragmentAssetUrls } from '../../render-cut/src/fragment-assets.mjs';
import { resolveProjectRealPath } from './project-real-path.mjs';
import { ConflictError, projectFileHash } from '../../edit-store/lib/write-gate.js';

/** プロジェクト内の書き込み先だけを返す（プロジェクト外を指す参照は null）。 */
export function resolveProjectWritePath(projectRoot, relativePath) {
  if (typeof relativePath !== 'string' || !relativePath.trim()) return null;
  const root = path.resolve(projectRoot);
  const absolute = path.resolve(root, relativePath.replace(/^\/+/, ''));
  const relative = path.relative(root, absolute);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    return null;
  }
  return absolute;
}

// Bind the edit to the original bytes only when they reproduce the displayed markup.
export function projectedFragmentHash(projectRoot, { htmlPath, html, part }, elements) {
  if (!htmlPath || part || typeof html !== 'string') return undefined;
  const target = resolveProjectWritePath(projectRoot, htmlPath);
  if (!target) return undefined;
  try {
    resolveProjectRealPath(projectRoot, htmlPath, { expect: 'file', allowMissing: true });
    const source = fs.existsSync(target) ? target : resolveProjectAssetPathSync(projectRoot, htmlPath);
    if (!source || !fs.statSync(source).isFile()) return undefined;
    const bytes = fs.readFileSync(source);
    const [overridden] = applyElementOverrides(bytes.toString('utf8'), elements);
    return rewriteFragmentAssetUrls(overridden, { htmlPath, urlPrefix: '/' }) === html
      ? projectFileHash(bytes) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 断片本文の書き戻しを準備する。書き込みはまだ行わない。
 * 既存の断片保存 API と同じ安全検査（参照先・実体・文字だけの差し替え・一時 URL 拒否）を通す。
 */
export function prepareOverlayFragmentWrite({ projectRoot, overlayId, htmlPath, html, nonce, expectedHash = undefined }) {
  if (typeof htmlPath !== 'string' || !htmlPath) {
    const error = new Error(`動く部品の HTML 参照先を特定できません: ${overlayId}`);
    error.status = 422;
    throw error;
  }
  const targetPath = resolveProjectWritePath(projectRoot, htmlPath);
  if (!targetPath) {
    const error = new Error('プロジェクト外への書き込みは拒否しました');
    error.status = 422;
    throw error;
  }
  let target = targetPath;
  let materialized = null;
  let sourcePath = target;
  try {
    // 途中のディレクトリや断片自体がプロジェクト外を指すリンクなら、読む前に拒否する
    // （既存ファイルでも字面の検査だけでは rename・読み取りがリンク先で行われる）。
    resolveProjectRealPath(projectRoot, htmlPath, { expect: 'file', allowMissing: true });
    if (!fs.existsSync(target)) {
      sourcePath = resolveProjectAssetPathSync(projectRoot, htmlPath);
      if (!sourcePath) {
        throw new Error(htmlPath.replaceAll('\\', '/').startsWith('assets/overlay/')
          ? `ライブラリに断片の実体がありません: ${htmlPath}`
          : `断片ファイルがありません: ${htmlPath}`);
      }
      const plan = materializedFragmentPlan(
        htmlPath,
        overlayId,
        nonce ?? crypto.randomUUID().replaceAll('-', ''),
      );
      materialized = { ...plan, directory: path.join(projectRoot, plan.targetDirectory) };
      resolveProjectRealPath(projectRoot, plan.targetDirectory, { expect: 'directory', allowMissing: true });
      if (fs.existsSync(materialized.directory)) throw new Error('断片の実体化先が既にあります');
      target = path.join(projectRoot, plan.targetPath);
    }
    if (!fs.statSync(sourcePath).isFile()) {
      throw new Error(`断片が通常のファイルではありません: ${htmlPath}`);
    }
  } catch (error) {
    if (error && typeof error === 'object' && !Number.isInteger(error.status)) error.status = 422;
    throw error;
  }
  let source;
  let candidate;
  let sourceHash;
  try {
    const bytes = fs.readFileSync(sourcePath);
    sourceHash = projectFileHash(bytes);
    if (expectedHash !== undefined && sourceHash !== expectedHash) throw new ConflictError([htmlPath]);
    source = bytes.toString('utf8');
    candidate = patchFragmentSourceText(source, html);
    assertNoSessionAssetUrl(candidate);
  } catch (error) {
    if (error && typeof error === 'object' && !Number.isInteger(error.status)) error.status = 422;
    throw error;
  }
  const relativeTarget = path.relative(path.resolve(projectRoot), path.resolve(target)).split(path.sep).join('/');
  return {
    projectRoot,
    overlayId,
    htmlPath,
    target,
    relativeTarget,
    sourcePath,
    source,
    sourceHash,
    expectedHash,
    candidate,
    changed: candidate !== source,
    materialized,
  };
}

/** 実体化するライブラリ断片の参照先ディレクトリをプロジェクト内へ写す。 */
export function copyMaterializedFragmentDirectory(plan, htmlPath = plan.htmlPath) {
  if (!plan.materialized) return;
  let sourceDirectory = path.dirname(plan.sourcePath);
  for (let depth = 1; depth < htmlPath.split(/[\\/]/).length - 3; depth++) {
    sourceDirectory = path.dirname(sourceDirectory);
  }
  if (plan.projectRoot) {
    const relativeDirectory = path.relative(path.resolve(plan.projectRoot), plan.materialized.directory);
    resolveProjectRealPath(plan.projectRoot, relativeDirectory, { expect: 'directory', allowMissing: true });
  }
  fs.mkdirSync(path.dirname(plan.materialized.directory), { recursive: true });
  fs.cpSync(sourceDirectory, plan.materialized.directory, {
    recursive: true,
    errorOnExist: true,
    force: false,
  });
}

export function fragmentWriteText(plan) {
  return plan.materialized ? withoutFragmentRootTiming(plan.candidate) : plan.candidate;
}
