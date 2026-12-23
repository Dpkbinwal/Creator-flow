// Platform guide (/guide): docs/30-Platform-Guide.md shown inside the app, so the team reads the same guide the repo
// keeps. The file is read when the page is built (and on each request in dev), never copied: one source, no drift.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { GuideToc } from '../../../components/guide-toc';
import { StaffOnly } from '../../../components/staff-only';
import { Card, PageHeader } from '../../../components/ui';
import { headings, Markdown } from '../../../lib/markdown';

export const dynamic = 'force-static';
export const metadata = { title: 'Platform guide · CreatorFlow' };

const FILE = '30-Platform-Guide.md';

function load(): string | null {
  // apps/web is the working directory in dev, builds and the Docker image (which copies the file to /app/docs).
  for (const p of [resolve(process.cwd(), '../../docs', FILE), resolve(process.cwd(), 'docs', FILE)]) {
    if (existsSync(p)) return readFileSync(p, 'utf8');
  }
  return null;
}

const field = (md: string, name: string) => new RegExp(`^\\|\\s*${name}\\s*\\|\\s*(.+?)\\s*\\|\\s*$`, 'm').exec(md)?.[1] ?? null;

export default function GuidePage() {
  const md = load();
  if (!md) {
    return (
      <>
        <PageHeader title="Platform guide" />
        <Card className="p-6 text-sm text-fg-2">The guide file (docs/{FILE}) is not in this build.</Card>
      </>
    );
  }
  const version = field(md, 'Version');
  const date = field(md, 'Date');
  return (
    <StaffOnly title="Platform guide">
      <PageHeader
        title="Platform guide"
        subtitle={<>How CreatorFlow works: the pipeline, AI models, skills and connectors (API keys, MCP, OAuth, webhooks).{version ? ` Version ${version}` : ''}{date ? `, ${date}.` : ''}</>}
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_240px]">
        <div className="min-w-0 lg:order-2"><GuideToc items={headings(md)} /></div>
        <Card className="min-w-0 px-5 py-6 text-[15px] text-fg-2 sm:px-8 lg:order-1">
          <article data-testid="platform-guide">
            <Markdown source={md} skipTitle />
          </article>
          <p className="mt-10 border-t border-line pt-4 text-xs text-fg-3">Source: docs/{FILE} in the repository. Edit the file to change this page.</p>
        </Card>
      </div>
    </StaffOnly>
  );
}
