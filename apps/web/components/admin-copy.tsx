'use client';
import { useState } from 'react';
import { Icon } from './icons';
import { Button } from './ui';

/** Read-only value with a Copy button (invite links, reset links). */
export function CopyField({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => { try { await navigator.clipboard.writeText(value); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* clipboard blocked */ } };
  return (
    <div>
      <p className="mb-1.5 text-sm font-medium text-fg-2">{label}</p>
      <div className="flex items-center gap-2 rounded-ctl border border-line-2 bg-surface-2 p-1.5 pl-3">
        <code className="min-w-0 flex-1 select-all truncate font-mono text-sm">{value}</code>
        <Button variant="secondary" className="h-8" onClick={copy}><Icon name={copied ? 'check' : 'copy'} className="h-3.5 w-3.5" />{copied ? 'Copied' : 'Copy'}</Button>
      </div>
    </div>
  );
}
