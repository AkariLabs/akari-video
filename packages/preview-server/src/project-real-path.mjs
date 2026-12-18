import fs from 'node:fs';
import path from 'node:path';

// プレビューサーバーが書く場所（断片・実体化先・録音セッション）の実体がプロジェクト内にあることを確かめる。
// 字面のパスだけを見ると、途中のディレクトリがプロジェクト外を指すリンクのとき
// rename・追記・mkdir がリンク先（プロジェクト外）で行われる。
// 各要素を lstat で辿り、リンクなら実体を realpath で求めてプロジェクトの実体と比べる。
// プロジェクト自体がリンク配下にある場合（/tmp → /private/tmp など）は、実体どうしで比べるので拒否しない。

function pathError(message) {
  const error = new Error(message);
  error.status = 422;
  return error;
}

function isInsideOrSame(root, target) {
  const relative = path.relative(root, target);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relative));
}

/**
 * プロジェクト相対パスの書き込み先を返す。途中の要素と（あれば）末端の実体がプロジェクト外なら 422 を投げる。
 * まだ無い要素は、mkdir / 書き込みで「実体がプロジェクト内と確かめた親」の下に作られるので許す。
 *
 * @param {string} projectRoot
 * @param {string} relativePath プロジェクト相対（/ 区切り・\ 区切りどちらでも可）
 * @param {{ expect?: 'file' | 'directory', allowMissing?: boolean }} [options]
 * @returns {string} 字面の絶対パス（実体がプロジェクト内と確認済み）
 */
export function resolveProjectRealPath(projectRoot, relativePath, { expect = 'file', allowMissing = true } = {}) {
  if (typeof relativePath !== 'string' || !relativePath.trim()) {
    throw pathError('書き込み先が指定されていません');
  }
  const root = path.resolve(projectRoot);
  const absolute = path.resolve(root, relativePath.replace(/^[\\/]+/, ''));
  const lexical = path.relative(root, absolute);
  if (!lexical || lexical === '..' || lexical.startsWith(`..${path.sep}`) || path.isAbsolute(lexical)) {
    throw pathError('プロジェクト外への書き込みは拒否しました');
  }
  let realRoot;
  try {
    realRoot = fs.realpathSync(root);
  } catch {
    throw pathError('プロジェクトが見つかりません');
  }
  const segments = lexical.split(path.sep);
  let current = root;
  for (let index = 0; index < segments.length; index += 1) {
    current = path.join(current, segments[index]);
    const last = index === segments.length - 1;
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch (error) {
      if (error?.code === 'ENOENT') {
        if (allowMissing) return absolute;
        throw pathError(`書き込み先がありません: ${relativePath}`);
      }
      throw error;
    }
    if (stat.isSymbolicLink()) {
      let real;
      try {
        real = fs.realpathSync(current);
      } catch {
        throw pathError(`リンク先がありません: ${path.relative(root, current)}`);
      }
      if (!isInsideOrSame(realRoot, real)) {
        throw pathError(`プロジェクト外を指すリンクを経由する書き込みは拒否しました: ${path.relative(root, current)}`);
      }
      stat = fs.statSync(current);
    }
    if (!last && !stat.isDirectory()) {
      throw pathError(`書き込み先の途中がディレクトリではありません: ${path.relative(root, current)}`);
    }
    if (last) {
      if (expect === 'file' && !stat.isFile()) {
        throw pathError(`書き込み先が通常のファイルではありません: ${relativePath}`);
      }
      if (expect === 'directory' && !stat.isDirectory()) {
        throw pathError(`書き込み先がディレクトリではありません: ${relativePath}`);
      }
    }
  }
  return absolute;
}
