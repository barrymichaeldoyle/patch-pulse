import * as vscode from 'vscode';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  getDependencyStatus,
  checkNpmDependencyStatuses,
  resolveAlias,
  simpleUpdate,
  PackageVersionCache,
} from '@patch-pulse/shared';
import { registryResolver } from '@patch-pulse/shared/registry';
import { dependencies } from './manifest';
import { releaseNotes } from './releases';

const updateCommand = 'patch-pulse.updateDependency';
type Entry = {
  id: string;
  name: string;
  range: vscode.Range;
  value: vscode.Range;
  label: string;
  latest?: string;
  replacement?: string;
  publicPackage: boolean;
};
type State = {
  version: number;
  entries: Entry[];
  notes: Map<string, ReturnType<typeof releaseNotes>>;
};
const isManifest = (doc: vscode.TextDocument) =>
  doc.uri.scheme === 'file' && doc.uri.path.endsWith('/package.json');
const config = () => vscode.workspace.getConfiguration('patchPulse');
const enabled = () =>
  vscode.workspace.isTrusted && config().get('enabled', true);

export function activate(context: vscode.ExtensionContext) {
  const type = vscode.window.createTextEditorDecorationType({
    after: {
      margin: '0 0 0 1em',
      color: new vscode.ThemeColor('descriptionForeground'),
      fontStyle: 'italic',
    },
  });
  const states = new Map<vscode.TextDocument, State>();
  const cache = new PackageVersionCache({ defaultTtlMs: 30 * 60 * 1000 });
  const timers = new Map<vscode.TextDocument, NodeJS.Timeout>();
  let periodic: NodeJS.Timeout | undefined;

  function paint(doc: vscode.TextDocument) {
    const entries = states.get(doc)?.entries ?? [];
    for (const editor of vscode.window.visibleTextEditors) {
      if (editor.document === doc)
        editor.setDecorations(
          type,
          entries.map((item) => ({
            range: item.value,
            renderOptions: { after: { contentText: item.label } },
          })),
        );
    }
  }
  function clear(doc: vscode.TextDocument) {
    clearTimeout(timers.get(doc));
    timers.delete(doc);
    states.delete(doc);
    paint(doc);
  }
  async function check(doc: vscode.TextDocument) {
    if (!enabled() || !isManifest(doc)) return;
    clear(doc);
    const state: State = {
      version: doc.version,
      entries: [],
      notes: new Map(),
    };
    states.set(doc, state);
    const rows = dependencies(doc.getText());
    if (!rows.length) return;
    try {
      const registryFor = registryResolver(
        vscode.workspace.getWorkspaceFolder(doc.uri)?.uri.fsPath ??
          dirname(doc.uri.fsPath),
      );
      // Different sections may pin the same dependency to different versions.
      const specs = Object.fromEntries(
        rows.map((row) => [resolveAlias(row.name, row.spec).name, 'latest']),
      );
      const results = await checkNpmDependencyStatuses(specs, {
        registryFor,
        cache,
        concurrency: 6,
      });
      const versions = new Map(
        results.map((result) => [result.packageName, result.latestVersion]),
      );
      if (
        states.get(doc) !== state ||
        doc.version !== state.version ||
        !enabled()
      )
        return;
      state.entries = rows.map((row) => {
        const name = resolveAlias(row.name, row.spec).name;
        const latest = versions.get(name);
        const result = getDependencyStatus({
          packageName: row.name,
          currentVersion: row.spec,
          latestVersion: latest,
        });
        const label = result.isOutdated
          ? '↑ ' + latest + ' · ' + result.updateType
          : result.status === 'up-to-date'
            ? 'Up to date'
            : result.status === 'latest-tag'
              ? 'Latest · ' + latest
              : 'Version unknown';
        const range = (offset: number) =>
          new vscode.Range(doc.positionAt(offset), doc.positionAt(row.end));
        return {
          id: randomUUID(),
          name,
          label,
          range: range(row.start),
          value: range(row.offset),
          latest,
          publicPackage: !!latest && !registryFor(name).registryUrl,
          replacement:
            latest && result.isOutdated
              ? simpleUpdate(row.spec, latest)
              : undefined,
        };
      });
      paint(doc);
    } catch {
      void vscode.window.showWarningMessage(
        'Patch Pulse could not read version or registry settings.',
      );
    }
  }
  function visible() {
    return [
      ...new Set(
        vscode.window.visibleTextEditors
          .map((e) => e.document)
          .filter(isManifest),
      ),
    ];
  }
  async function refresh(force = false) {
    if (force) cache.clearAll();
    await Promise.all(visible().map(check));
  }
  function configure() {
    clearInterval(periodic);
    for (const doc of [...states.keys(), ...timers.keys()]) clear(doc);
    if (!enabled()) return;
    if (config().get('checkOnOpen', true)) void refresh();
    const seconds = config().get<number>('updateInterval', 3600);
    if (seconds > 0)
      periodic = setInterval(
        () => void refresh(true),
        Math.min(seconds, 2147483) * 1000,
      );
  }
  context.subscriptions.push(
    type,
    vscode.commands.registerCommand('patch-pulse.checkVersions', () =>
      refresh(),
    ),
    vscode.commands.registerCommand('patch-pulse.refreshVersions', () =>
      refresh(true),
    ),
    vscode.commands.registerCommand(updateCommand, async (id: string) => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || !enabled()) return;
      const state = states.get(editor.document);
      const item = state?.entries.find((row) => row.id === id);
      if (state?.version !== editor.document.version || !item?.replacement)
        return;
      await editor.edit((builder) =>
        builder.replace(item.value, JSON.stringify(item.replacement)),
      );
    }),
    vscode.languages.registerHoverProvider(
      { scheme: 'file', pattern: '**/package.json' },
      {
        async provideHover(doc, pos, cancellation) {
          const state = states.get(doc);
          const item = state?.entries.find((row) => row.range.contains(pos));
          if (!enabled() || !state || !item || state.version !== doc.version)
            return;
          const md = new vscode.MarkdownString();
          md.appendText(item.name + ' · ' + item.label);
          if (item.replacement) {
            md.isTrusted = { enabledCommands: [updateCommand] };
            const args = encodeURIComponent(JSON.stringify([item.id]));
            md.appendMarkdown(
              '\n\n[Update to ' +
                item.replacement +
                '](command:' +
                updateCommand +
                '?' +
                args +
                ')',
            );
          }
          if (item.publicPackage && item.latest) {
            const key = item.name + '@' + item.latest;
            const pending =
              state.notes.get(key) ??
              releaseNotes(item.name, item.latest).catch(() => undefined);
            state.notes.set(key, pending);
            const notes = await pending;
            if (
              cancellation.isCancellationRequested ||
              states.get(doc) !== state
            )
              return;
            if (notes) {
              md.appendMarkdown('\n\n[Release notes](' + notes.url + ')');
              if (notes.body) md.appendMarkdown('\n\n').appendText(notes.body);
            } else
              md.appendMarkdown(
                '\n\n[Package on npm](https://www.npmjs.com/package/' +
                  encodeURIComponent(item.name) +
                  ')',
              );
          }
          return new vscode.Hover(md, item.range);
        },
      },
    ),
    vscode.window.onDidChangeVisibleTextEditors(() => {
      const docs = visible();
      for (const doc of states.keys()) if (!docs.includes(doc)) clear(doc);
      for (const doc of docs) {
        if (states.has(doc)) paint(doc);
        else if (config().get('checkOnOpen', true)) void check(doc);
      }
    }),
    vscode.workspace.onDidChangeTextDocument(({ document }) => {
      if (!isManifest(document) || !enabled()) return;
      const active = states.has(document) || timers.has(document);
      clear(document);
      if (active)
        timers.set(
          document,
          setTimeout(() => void check(document), 300),
        );
    }),
    vscode.workspace.onDidCloseTextDocument(clear),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('patchPulse')) configure();
    }),
    {
      dispose() {
        clearInterval(periodic);
        timers.forEach((timer) => clearTimeout(timer));
        states.clear();
      },
    },
  );
  configure();
}
