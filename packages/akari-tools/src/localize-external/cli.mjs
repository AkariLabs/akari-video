// `akari tools localize-external <project> [--apply]`
//
// 書き出し・lint・プレビューはネットへ出ない（方針は変えない）。作者が明示に実行したときだけ、
// 外部 URL の参照を取得して `assets/external/` に置き、断片の参照を相対パスへ書き換える。
import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { toolsText } from '../i18n.mjs';
import { FETCH_LIMITS, fetchExternal, resolveFetchUrl, sha256Hex } from './fetch.mjs';
import {
  EXTERNAL_ORIGIN, LEDGER_RELATIVE, LocalizeLedgerError, appendLedgerItem, assignExternalPath,
  externalPathKey, findLedgerItem, normalizeExternalAssetPath, readLedger, resolveExternalAssetFile,
  writeLedger,
} from './ledger.mjs';
import { applyReferenceRewrites, relativeAssetReference } from './rewrite.mjs';
import { ProjectPathError, resolveProjectFile } from './paths.mjs';
import {
  collectFragmentPaths, isExternalUrl, localStylesheetReferences, projectRelativePath,
  scanCssExternalReferences, scanHtmlExternalReferences,
} from './scan.mjs';

export const LOCALIZE_EXTERNAL_VERSION = 1;

export function localizeExternalUsage() {
  return [
    toolsText('tools.localizeExternal.cli.usage'),
    '',
    `  ${toolsText('tools.localizeExternal.cli.option.apply')}`,
    `  ${toolsText('tools.localizeExternal.cli.option.dryRun')}`,
    `  ${toolsText('tools.localizeExternal.cli.option.allowHttp')}`,
    `  ${toolsText('tools.localizeExternal.cli.option.json')}`,
  ].join('\n');
}

function parseArgs(argv) {
  const parsed = { apply: false, dryRun: false, allowHttp: false, json: false, help: false, project: undefined };
  for (const arg of argv) {
    if (arg === '--apply') parsed.apply = true;
    else if (arg === '--dry-run') parsed.dryRun = true;
    else if (arg === '--allow-http') parsed.allowHttp = true;
    else if (arg === '--json') parsed.json = true;
    else if (arg === '--help' || arg === '-h') parsed.help = true;
    else if (arg.startsWith('-')) return { error: toolsText('tools.localizeExternal.cli.unknownOption', { option: arg }) };
    else if (parsed.project === undefined) parsed.project = arg;
    else return { error: toolsText('tools.localizeExternal.cli.extraArgument', { value: arg }) };
  }
  if (parsed.apply && parsed.dryRun) return { error: toolsText('tools.localizeExternal.cli.bothModes') };
  return { parsed };
}

// 取得側（fetch.mjs）の理由コード → メッセージの key。
const REASON_KEYS = new Map([
  ['invalid-url', 'invalidUrl'],
  ['scheme', 'scheme'],
  ['http-not-allowed', 'httpNotAllowed'],
  ['credentials', 'credentials'],
  ['network', 'network'],
  ['http-status', 'httpStatus'],
  ['redirect-host', 'redirectHost'],
  ['redirect-invalid', 'redirectInvalid'],
  ['redirect-limit', 'redirectLimit'],
  ['html', 'html'],
  ['too-large', 'tooLarge'],
  ['total-too-large', 'totalTooLarge'],
  ['unsafe-path', 'unsafePath'],
  ['project-path-unsafe', 'projectPathUnsafe'],
]);

function reasonText(reason) {
  const name = REASON_KEYS.get(String(reason ?? ''));
  return toolsText(`tools.localizeExternal.cli.reason.${name ?? 'unknown'}`, { reason: String(reason ?? 'unknown') });
}

async function readTextIfPresent(file) {
  try {
    return await fs.readFile(file, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

export async function runLocalizeExternalCli(argv, {
  stdout = process.stdout, stderr = process.stderr, fetchImpl = fetch, cwd = process.cwd(),
  now = () => new Date(), limits = FETCH_LIMITS,
} = {}) {
  // 人間向けの行は --json のとき出さない（stdout は JSON 1 行だけにする）。
  let jsonMode = false;
  const write = (stream, text) => { if (!jsonMode || stream !== stdout) stream.write(`${text}\n`); };
  const parsedResult = parseArgs(argv);
  if (parsedResult.error) {
    write(stderr, parsedResult.error);
    write(stderr, localizeExternalUsage());
    return 2;
  }
  const options = parsedResult.parsed;
  jsonMode = options.json;
  if (options.help) {
    write(stdout, localizeExternalUsage());
    return 0;
  }
  const projectRoot = resolve(cwd, options.project ?? '.');
  const editPath = join(projectRoot, 'edit.json');
  const editText = await readTextIfPresent(editPath);
  if (editText === null) {
    write(stderr, toolsText('tools.localizeExternal.cli.noEdit', { path: editPath }));
    return 2;
  }
  let edit;
  try {
    edit = JSON.parse(editText);
  } catch {
    write(stderr, toolsText('tools.localizeExternal.cli.invalidEdit', { path: editPath }));
    return 2;
  }

  let ledgerState;
  try {
    ledgerState = await readLedger(projectRoot);
  } catch (error) {
    if (error instanceof LocalizeLedgerError) {
      write(stderr, toolsText('tools.localizeExternal.cli.ledgerInvalid', { path: LEDGER_RELATIVE }));
      return 2;
    }
    throw error;
  }
  const ledger = ledgerState.ledger;

  const summary = {
    version: LOCALIZE_EXTERNAL_VERSION,
    project: projectRoot,
    mode: options.apply ? 'apply' : 'dry-run',
    fragments: [],
    references: [],
    items: [],
    failures: [],
    rewritten: [],
    ledger: LEDGER_RELATIVE,
    total_bytes: 0,
  };

  const units = [];
  const queued = new Set();
  // プロジェクト外を指す symlink の断片は、読む前・書く前にここで止めて失敗報告する。
  const reportUnsafeFile = (rel) => {
    summary.failures.push({ url: null, file: rel, element: null, reason: 'project-path-unsafe' });
    write(stderr, toolsText('tools.localizeExternal.cli.fragmentUnsafe', { path: rel }));
  };
  const queueHtml = async (rel) => {
    if (queued.has(rel)) return;
    queued.add(rel);
    let resolved;
    try {
      resolved = await resolveProjectFile(projectRoot, rel);
    } catch (error) {
      if (!(error instanceof ProjectPathError)) throw error;
      summary.fragments.push({ path: rel, missing: false, outsideProject: true });
      reportUnsafeFile(rel);
      return;
    }
    const text = resolved.exists ? await readTextIfPresent(resolved.file) : null;
    if (text === null) {
      summary.fragments.push({ path: rel, missing: true });
      write(stderr, toolsText('tools.localizeExternal.cli.fragmentMissing', { path: rel }));
      return;
    }
    summary.fragments.push({ path: rel, missing: false });
    units.push({ rel, kind: 'html', text });
  };

  for (const declared of collectFragmentPaths(edit)) {
    const rel = projectRelativePath(declared);
    if (rel === null) {
      summary.fragments.push({ path: String(declared), missing: true, outsideProject: true });
      continue;
    }
    await queueHtml(rel);
  }

  // 保存先の衝突判定は台帳に載っていないファイルも見る（同期の述語で渡す）。
  const existingAssets = await listExistingAssets(projectRoot);

  const resolved = new Map();
  let fetchedBytes = 0;
  // 台帳は 1 件でも動いたときだけ書く（失敗だけの実行で空の INDEX.json を作らない）。
  let ledgerChanged = false;

  const fail = (unit, reference, reason, extra = {}) => {
    summary.failures.push({ url: reference.raw, file: unit.rel, element: reference.element, reason, ...extra });
    write(stderr, toolsText('tools.localizeExternal.cli.failure', {
      url: reference.raw, file: unit.rel, reason: reasonText(reason),
    }));
    return null;
  };

  const localize = async (unit, reference) => {
    const target = resolveFetchUrl(reference.raw, { allowHttp: options.allowHttp });
    if (target.error) return fail(unit, reference, target.error);
    const url = target.url;
    if (resolved.has(url)) return resolved.get(url);
    const existing = findLedgerItem(ledger, url);
    // 台帳の path は assets/external の中だけ。形が不正な項目は readLedger が落とし、
    // symlink など実体が外へ出る項目はここで使わず、取得後に安全なパスへ振り直す。
    const existingPath = existing ? normalizeExternalAssetPath(existing.path) : null;
    const existingTarget = existingPath ? await resolveExternalAssetFile(projectRoot, existingPath)
      .catch(() => null) : null;
    if (existing && existingTarget && await fileMatchesEntry(projectRoot, existing)) {
      resolved.set(url, existing);
      summary.items.push({ ...existing, reused: true });
      return existing;
    }
    const fetched = await fetchExternal(url, {
      fetchImpl,
      allowHttp: options.allowHttp,
      limits,
      remainingBytes: limits.totalBytes - fetchedBytes,
    });
    if (!fetched.ok) return fail(unit, reference, fetched.reason, fetched.status ? { status: fetched.status } : {});
    const sha256 = sha256Hex(fetched.bytes);
    const assignPath = () => assignExternalPath({
      url: new URL(url), sha256,
      // 既存項目の path は自身の予約から外して、新しい安全な別名を割り当て直す。
      ledger: existing ? { ...ledger, items: ledger.items.filter((item) => item !== existing) } : ledger,
      contentType: fetched.contentType,
      // 未登録ファイル（台帳に無い既存ファイル）とも、大文字小文字を畳んだキーで衝突を避ける。
      exists: (candidate) => {
        const candidateKey = externalPathKey(candidate);
        return existingAssets.has(candidateKey)
          || (existingPath !== null && existingTarget === null
            && externalPathKey(existingPath) === candidateKey);
      },
    });
    const existingPathUsable = existingPath !== null && existingTarget !== null
      && !ledger.items.some((item) => item !== existing
        && typeof item?.path === 'string' && externalPathKey(item.path) === externalPathKey(existingPath));
    const fetchedAt = now().toISOString();
    // 台帳の更新・記録・resolved への登録は、保存が成功してから（新規項目と同じ順）。
    // 先に resolved へ載せると、writeAsset が失敗しても 2 件目以降が実体の無いパスへ
    // 書き換わり、items にも「取り込んだ」扱いが残る。
    const commitWritten = async (destination) => {
      if (existing) {
        Object.assign(existing, { path: destination, sha256, bytes: fetched.bytes.length,
          content_type: fetched.contentType, fetched_at: fetchedAt, license: 'unknown', origin: EXTERNAL_ORIGIN });
        summary.items.push({ ...existing });
        resolved.set(url, existing);
        fetchedBytes += fetched.bytes.length;
        summary.total_bytes = fetchedBytes;
        ledgerChanged = true;
        return existing;
      }
      const entry = {
        url,
        path: destination,
        sha256,
        bytes: fetched.bytes.length,
        content_type: fetched.contentType,
        fetched_at: fetchedAt,
        license: 'unknown',
        note: toolsText('tools.localizeExternal.cli.ledgerNote'),
        origin: EXTERNAL_ORIGIN,
      };
      appendLedgerItem(ledger, entry);
      ledgerChanged = true;
      fetchedBytes += fetched.bytes.length;
      summary.total_bytes = fetchedBytes;
      summary.items.push({ ...entry });
      resolved.set(url, entry);
      write(stdout, toolsText('tools.localizeExternal.cli.item', { path: entry.path, url }));
      return entry;
    };
    if (existing && existingPathUsable) {
      // この URL の既存項目が安全な実体を持つときだけ、その path を更新する。
      try {
        await writeAsset(projectRoot, existingPath, fetched.bytes);
      } catch (error) {
        if (error instanceof LocalizeLedgerError) return fail(unit, reference, 'unsafe-path');
        throw error;
      }
      return commitWritten(existingPath);
    }
    // 新規の保存先は排他的に作成する（`wx`）。既存の未登録ファイルや競合で `EEXIST` に
    // なったら上書きせず、ハッシュ付きの別名を割り当て直す。
    let assignment = assignPath();
    let destination = null;
    for (let attempt = 0; attempt < 1000; attempt += 1) {
      try {
        await writeAsset(projectRoot, assignment.path, fetched.bytes, { exclusive: true });
        destination = assignment.path;
        break;
      } catch (error) {
        if (error instanceof LocalizeLedgerError) return fail(unit, reference, 'unsafe-path');
        if (error?.code === 'EEXIST') {
          existingAssets.add(externalPathKey(assignment.path));
          assignment = assignPath();
          continue;
        }
        throw error;
      }
    }
    if (destination === null) return fail(unit, reference, 'unsafe-path');
    existingAssets.add(externalPathKey(destination));
    return commitWritten(destination);
  };

  const processedCss = new Set();
  for (let index = 0; index < units.length; index += 1) {
    const unit = units[index];
    const references = unit.kind === 'css'
      ? scanCssExternalReferences(unit.text)
      : scanHtmlExternalReferences(unit.text);
    for (const reference of references) {
      summary.references.push({ file: unit.rel, element: reference.element, attribute: reference.attribute, url: reference.raw });
      if (!options.json) {
        write(stdout, toolsText('tools.localizeExternal.cli.referenceLine', {
          file: unit.rel, element: reference.element, attribute: reference.attribute, url: reference.raw,
        }));
      }
    }
    if (!options.apply) {
      // CSS は 1 段だけ中を見る（dry-run でも一覧に出す）。
      await enqueueLocalStylesheets(unit, projectRoot, processedCss, units, reportUnsafeFile);
      continue;
    }
    const replacements = new Map();
    for (const reference of references) {
      const entry = await localize(unit, reference);
      if (entry) replacements.set(reference.start, relativeAssetReference(unit.rel, entry.path));
    }
    if (replacements.size > 0) {
      const result = applyReferenceRewrites(unit.text, references, (reference) => {
        const replacement = replacements.get(reference.start);
        if (replacement === undefined) return null;
        return { replacement, url: reference.raw };
      });
      if (result.text !== unit.text) {
        // 書き込み直前にも実体を検査する（読み取り後に symlink へ差し替えられても書かない）。
        const target = await resolveProjectFile(projectRoot, unit.rel).catch((error) => {
          if (error instanceof ProjectPathError) return null;
          throw error;
        });
        if (!target?.exists) {
          reportUnsafeFile(unit.rel);
        } else {
          // 同じディレクトリの新しい一時ファイルへ書いて rename する。ハードリンクで共有された
          // テンプレート原本を書き換えず、プロジェクト側のエントリだけを置き換える。
          const temporary = `${target.real}.${randomUUID()}.tmp`;
          try {
            await fs.writeFile(temporary, result.text, { encoding: 'utf8', flag: 'wx' });
            await fs.rename(temporary, target.real);
          } finally {
            await fs.rm(temporary, { force: true });
          }
          summary.rewritten.push(unit.rel);
          write(stdout, toolsText('tools.localizeExternal.cli.rewrote', { file: unit.rel }));
        }
      }
    }
    await enqueueLocalStylesheets(unit, projectRoot, processedCss, units, reportUnsafeFile);
  }

  if (options.apply && ledgerChanged) {
    await writeLedger(projectRoot, ledger);
    const unknown = ledger.items.filter((item) => item.license !== 'known' && item.license !== 'cleared').length;
    if (unknown > 0) write(stdout, toolsText('tools.localizeExternal.cli.licenseUnknown', { count: unknown, ledger: LEDGER_RELATIVE }));
  }

  const payload = {
    ...summary,
    reference_count: summary.references.length,
    applied_count: options.apply ? summary.items.filter((item) => !item.reused).length : 0,
    reused_count: summary.items.filter((item) => item.reused).length,
    failure_count: summary.failures.length,
  };
  if (options.json) {
    stdout.write(`${JSON.stringify(payload)}\n`);
  } else if (summary.references.length === 0) {
    write(stdout, toolsText('tools.localizeExternal.cli.noReferences'));
  } else if (options.apply) {
    write(stdout, toolsText('tools.localizeExternal.cli.applySummary', {
      count: payload.applied_count, failed: payload.failure_count,
      bytes: summary.total_bytes, ledger: LEDGER_RELATIVE,
    }));
    write(stdout, toolsText('tools.localizeExternal.cli.nextStep'));
  } else {
    write(stdout, toolsText('tools.localizeExternal.cli.dryRunSummary', {
      count: summary.references.length, ledger: LEDGER_RELATIVE,
    }));
  }
  return summary.failures.length > 0 ? 1 : 0;
}

async function enqueueLocalStylesheets(unit, projectRoot, processedCss, units, reportUnsafeFile) {
  if (unit.kind !== 'html') return;
  for (const href of localStylesheetReferences(unit.text)) {
    if (isExternalUrl(href)) continue;
    // `<link href>` は断片からの相対パスなので、断片のディレクトリから解く。
    const declared = unit.rel.includes('/') ? `${unit.rel.slice(0, unit.rel.lastIndexOf('/'))}/${href}` : href;
    const rel = projectRelativePath(declared.replace(/[?#].*$/u, ''));
    if (rel === null || processedCss.has(rel)) continue;
    processedCss.add(rel);
    let resolved;
    try {
      resolved = await resolveProjectFile(projectRoot, rel);
    } catch (error) {
      if (!(error instanceof ProjectPathError)) throw error;
      reportUnsafeFile(rel);
      continue;
    }
    if (!resolved.exists) continue;
    const text = await readTextIfPresent(resolved.file);
    if (text === null) continue;
    units.push({ rel, kind: 'css', text });
  }
}

/** `assets/external/` にある既存ファイル（台帳の有無と無関係に衝突を避ける）。 */
async function listExistingAssets(projectRoot) {
  const found = new Set();
  const walk = async (directory) => {
    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const absolute = join(directory, entry.name);
      if (entry.isDirectory()) await walk(absolute);
      else if (entry.isFile()) {
        found.add(externalPathKey(relative(projectRoot, absolute).split(sep).join('/')));
      }
    }
  };
  await walk(join(projectRoot, 'assets', 'external'));
  return found;
}

async function fileMatchesEntry(projectRoot, entry) {
  let file;
  try {
    // 読み取りにも書き込みと同じ実体検査を通す（symlink で外を読まない）。
    file = await resolveExternalAssetFile(projectRoot, entry.path);
  } catch {
    return false;
  }
  try {
    const bytes = await fs.readFile(file);
    return createHash('sha256').update(bytes).digest('hex') === entry.sha256;
  } catch {
    return false;
  }
}

async function writeAsset(projectRoot, relativePath, bytes, { exclusive = false } = {}) {
  const destination = await resolveExternalAssetFile(projectRoot, relativePath);
  await fs.mkdir(dirname(destination), { recursive: true });
  await fs.writeFile(destination, bytes, exclusive ? { flag: 'wx' } : undefined);
}
