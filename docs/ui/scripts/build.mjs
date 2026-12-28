// Orchestrator for Donezo Kanban FigCraft Build (Phases 1–7)
// Usage: node docs/ui/scripts/build.mjs [--export] [--page "00 Design System"]

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildPageCommands } from './figcraft-dsl.mjs';
import { buildDesignSystemPage } from './pages/00-design-system.mjs';
import { buildAuthOnboardingPage } from './pages/01-auth-onboarding.mjs';
import { buildProjectsAdminPage } from './pages/02-projects-admin.mjs';
import { buildBoardWorkspacePage } from './pages/03-board-workspace.mjs';
import { buildCardDetailPage } from './pages/04-card-detail.mjs';
import { buildModalsSyncStatesPage } from './pages/05-modals-sync-states.mjs';
import { buildMobileResponsivePage } from './pages/06-mobile-responsive.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKSPACE_ROOT = path.resolve(__dirname, '../../..');
const UI_DIR = path.resolve(__dirname, '..');
const OUT_FIGCRAFT = path.join(UI_DIR, 'donezo-kanban.figcraft');
const OUT_SCRIPT_JSON = path.join(UI_DIR, 'generated-commands.json');
const PREVIEW_DIR = path.join(UI_DIR, 'previews');

const args = process.argv.slice(2);
const shouldExport = args.includes('--export');
const pageArgIdx = args.indexOf('--page');
const exportPage = pageArgIdx !== -1 ? args[pageArgIdx + 1] : null;

const pages = [
  buildDesignSystemPage(),
  buildAuthOnboardingPage(),
  buildProjectsAdminPage(),
  buildBoardWorkspacePage(),
  buildCardDetailPage(),
  buildModalsSyncStatesPage(),
  buildMobileResponsivePage(),
];

const commands = buildPageCommands(pages);
fs.writeFileSync(OUT_SCRIPT_JSON, JSON.stringify(commands, null, 2), 'utf8');

function runFigcraft(figcraftArgs) {
  const flatpakArgs = [
    'run',
    `--filesystem=${WORKSPACE_ROOT}`,
    '--command=figcraft-cli',
    'ai.storyteller.figcraft',
    ...figcraftArgs,
  ];
  return execFileSync('flatpak', flatpakArgs, {
    cwd: WORKSPACE_ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

console.log(`Building ${OUT_FIGCRAFT} from ${commands.length} FigCraft commands...`);
const runOut = runFigcraft([
  'run',
  '--automation-read-root', WORKSPACE_ROOT,
  '--automation-write-root', WORKSPACE_ROOT,
  '--out', OUT_FIGCRAFT,
  OUT_SCRIPT_JSON,
]);
const lines = runOut.trim().split('\n').filter(Boolean);
console.log(`FigCraft run completed (${lines.length} command steps).`);

if (shouldExport) {
  fs.mkdirSync(PREVIEW_DIR, { recursive: true });
  const targets = exportPage ? [exportPage] : pages.map((p) => p.name);
  for (const pageName of targets) {
    const slug = pageName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const outDir = path.join(PREVIEW_DIR, slug);
    fs.mkdirSync(outDir, { recursive: true });
    console.log(`Exporting PNGs for page "${pageName}" -> ${outDir}`);
    runFigcraft([
      'export',
      '--automation-read-root', WORKSPACE_ROOT,
      '--automation-write-root', WORKSPACE_ROOT,
      '--page', pageName,
      '--format', 'png',
      '--scale', '1',
      '--out', outDir,
      OUT_FIGCRAFT,
    ]);
  }
}
