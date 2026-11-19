// プロジェクト内のファイルを、実体（symlink 解決後）で検査する。
//
// localize-external は宣言された HTML / CSS を読んで書き戻す。字句上の project 相対パスだけを
// 見ていると、断片やその祖先がプロジェクト外を指す symlink のときに、別プロジェクトの
// ファイルを読んだり書き換えたりしてしまう。読み取り前・書き込み前の両方でここを通す。
import { promises as fs } from 'node:fs';
import { dirname, join, sep } from 'node:path';

export class ProjectPathError extends Error {
  constructor(message = 'project-path-unsafe') {
    super(message);
    this.name = 'ProjectPathError';
    this.code = 'project-path-unsafe';
  }
}

function isWithin(root, candidate) {
  return candidate === root || candidate.startsWith(`${root}${sep}`);
}

/** 存在しない末尾を許して realpath を解決する。壊れた symlink は ProjectPathError。 */
async function realpathAllowMissing(target) {
  const missing = [];
  let current = target;
  for (;;) {
    try {
      return join(await fs.realpath(current), ...missing.reverse());
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      // 実体が無いだけなら親へ。lstat が通るのに realpath が ENOENT なら壊れた symlink。
      const stat = await fs.lstat(current).catch((lstatError) => {
        if (lstatError?.code === 'ENOENT') return null;
        throw lstatError;
      });
      if (stat) throw new ProjectPathError();
    }
    const parent = dirname(current);
    if (parent === current) throw new ProjectPathError();
    missing.push(current.slice(parent.length).replace(/^[\\/]/u, ''));
    current = parent;
  }
}

/**
 * `relativePath`（project 相対）の実体がプロジェクトの中にあることを確かめる。
 * 返り値は `{ file, real, exists }`。`file` は字句上の絶対パス（読み書きに使う）、
 * `exists` は symlink 自身も含めた存在（壊れた symlink はここへ来る前に拒否する）。
 */
export async function resolveProjectFile(projectRoot, relativePath) {
  if (typeof relativePath !== 'string' || relativePath === '') throw new ProjectPathError();
  if (relativePath.startsWith('/') || /^[A-Za-z]:/u.test(relativePath)) throw new ProjectPathError();
  const segments = relativePath.split('/');
  if (segments.some((segment) => segment === '..')) throw new ProjectPathError();
  const realRoot = await fs.realpath(projectRoot);
  const file = join(realRoot, ...segments);
  const real = await realpathAllowMissing(file);
  if (real === realRoot || !isWithin(realRoot, real)) throw new ProjectPathError();
  let exists = true;
  try {
    await fs.lstat(file);
  } catch (error) {
    if (error?.code === 'ENOENT') exists = false;
    else throw error;
  }
  return { file, real, exists };
}
