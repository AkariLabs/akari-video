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

/**
 * 断片本文の書き戻しを準備する。書き込みはまだ行わない。
 * 既存の断片保存 API と同じ安全検査（参照先・実体・文字だけの差し替え・一時 URL 拒否）を通す。
 */
export function prepareOverlayFragmentWrite({ projectRoot, overlayId, htmlPath, html, nonce }) {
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
  try {
    source = fs.readFileSync(sourcePath, 'utf8');
    candidate = patchFragmentSourceText(source, html);
    assertNoSessionAssetUrl(candidate);
  } catch (error) {
    if (error && typeof error === 'object' && !Number.isInteger(error.status)) error.status = 422;
    throw error;
  }
  return {
    overlayId,
    htmlPath,
    target,
    sourcePath,
    source,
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
