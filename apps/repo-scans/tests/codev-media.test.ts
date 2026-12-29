// Scan 8 (#507): images and videos under codev/ stay small, per file and in
// total. A pull request nearly merged 145 screenshots (8.8 MiB) into
// codev/reviews/assets/; with merge commits only, they would have stayed in
// develop's history for good. It reads the sizes of the files git tracks, so
// untracked scratch files are never counted.
//
// Proven on planted trees (an oversized file, a total over budget, and near
// misses just under each cap) before it is trusted on the tree; asserts a file
// floor so an empty walk cannot pass, and prints its counts.
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MEDIA_FILE_CAP_BYTES,
  MEDIA_TOTAL_CAP_BYTES,
  REPO_ROOT,
  codevMediaScan,
  isCodevMedia,
  trackedFiles,
} from './scan';

/** Every tracked regular file with its size. A tracked path absent from the working tree is skipped. */
function trackedSizes(): { path: string; bytes: number }[] {
  return trackedFiles().flatMap((file) => {
    const abs = path.join(REPO_ROOT, file);
    if (!existsSync(abs)) return [];
    const stat = statSync(abs);
    return stat.isFile() ? [{ path: file, bytes: stat.size }] : [];
  });
}

const KIB = 1024;

describe('scan 8: images and videos under codev/ stay under their caps (#507)', () => {
  it('counts each image and video extension under codev/, in any case, and nothing else', () => {
    for (const ext of ['png', 'jpg', 'jpeg', 'gif', 'webp', 'mp4', 'mov', 'webm', 'PNG', 'JpEg']) {
      expect(isCodevMedia(`codev/reviews/assets/x.${ext}`), ext).toBe(true);
    }
    for (const other of [
      'codev/reviews/x.md',
      'codev/reviews/x.svg',
      'codev/reviews/x.png.md',
      'codev/reviews/png',
      'apps/frontend/assets/icon.png',
      'docs/codev/x.png',
      'x-codev/y.png',
    ]) {
      expect(isCodevMedia(other), other).toBe(false);
    }
  });

  it('fails on one oversized file, and names it with the side-branch alternative', () => {
    const big = 'codev/reviews/assets/507-x/big.png';
    const scan = codevMediaScan([
      { path: big, bytes: MEDIA_FILE_CAP_BYTES + 1 },
      { path: 'codev/reviews/assets/507-x/small.jpg', bytes: 10 * KIB },
      // Not media, and not under codev/: ignored whatever their size.
      { path: 'codev/reviews/507-x.md', bytes: 50 * 1024 * KIB },
      { path: 'apps/frontend/assets/huge.png', bytes: 50 * 1024 * KIB },
    ]);
    expect(scan.oversized).toEqual([{ path: big, bytes: MEDIA_FILE_CAP_BYTES + 1 }]);
    expect(scan.overBudget).toBe(false);
    expect(scan.failure).toContain(big);
    expect(scan.failure).not.toContain('small.jpg');
    expect(scan.failure).toContain('never merged');
    expect(scan.failure).toContain('link them from the PR');
  });

  it('fails on a total over budget though every file is under the cap, and names them all', () => {
    // Eight files of 290 KiB: 2320 KiB, over the 2048 KiB budget.
    const files = Array.from({ length: 8 }, (_, i) => ({ path: `codev/reviews/assets/shot-${i}.webp`, bytes: 290 * KIB }));
    const scan = codevMediaScan(files);
    expect(scan.oversized).toEqual([]);
    expect(scan.overBudget).toBe(true);
    expect(scan.total).toBe(8 * 290 * KIB);
    for (const file of files) expect(scan.failure).toContain(file.path);
    expect(scan.failure).toContain('never merged');
  });

  it('passes the near misses: a file exactly at the cap, one just under, a total exactly at the budget', () => {
    expect(codevMediaScan([{ path: 'codev/a.png', bytes: MEDIA_FILE_CAP_BYTES }]).failure).toBe('');
    expect(codevMediaScan([{ path: 'codev/a.mp4', bytes: MEDIA_FILE_CAP_BYTES - 1 }]).failure).toBe('');
    // 8 × 256 KiB = exactly 2 MiB.
    const atBudget = Array.from({ length: 8 }, (_, i) => ({ path: `codev/s-${i}.gif`, bytes: 256 * KIB }));
    expect(codevMediaScan(atBudget)).toMatchObject({ total: MEDIA_TOTAL_CAP_BYTES, overBudget: false, failure: '' });
    // One byte more is over.
    expect(codevMediaScan([...atBudget, { path: 'codev/one-more.gif', bytes: 1 }]).overBudget).toBe(true);
  });

  it('the tracked tree is within both caps', () => {
    const files = trackedSizes();
    // An empty walk must not pass.
    expect(files.length).toBeGreaterThan(1500);
    const scan = codevMediaScan(files);
    console.info(
      `[source-scan] codev media: ${scan.media.length} files, ${(scan.total / KIB).toFixed(1)} KiB in all ` +
        `(budget ${MEDIA_TOTAL_CAP_BYTES / KIB} KiB), largest ${((scan.media[0]?.bytes ?? 0) / KIB).toFixed(1)} KiB ` +
        `(cap ${MEDIA_FILE_CAP_BYTES / KIB} KiB), ${scan.oversized.length} over the cap, of ${files.length} tracked files`
    );
    expect(scan.failure).toBe('');
    // 5 images on 2026-12-20: the walk reaches the media codev/ holds.
    expect(scan.media.length).toBeGreaterThan(0);
  });
});
