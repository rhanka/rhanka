import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  loadCommitDetailsCache,
  sanitizeCommitDetail,
  saveCommitDetailsCache
} from '../scripts/github-profile-stats.mjs';

const commitCacheSchemaVersion = 1;

function fullApiCommitDetail(overrides = {}) {
  return {
    sha: 'abc123',
    parents: [{ sha: 'parent-sha', url: 'https://api.github.com/parent' }],
    author: {
      login: 'rhanka',
      id: 42,
      avatar_url: 'https://avatars.githubusercontent.com/u/42',
      url: 'https://api.github.com/users/rhanka'
    },
    committer: {
      login: 'rhanka',
      id: 42,
      avatar_url: 'https://avatars.githubusercontent.com/u/42'
    },
    commit: {
      author: {
        name: 'Rhanka',
        email: 'rhanka@example.com',
        date: '2026-04-29T11:00:00.000Z'
      },
      committer: {
        name: 'Rhanka',
        email: 'rhanka@example.com',
        date: '2026-04-29T11:00:00.000Z'
      },
      message: 'feat: add stats cache\n\nLong body that must be dropped.\n'.repeat(20),
      parents: [{ sha: 'parent-sha', url: 'https://api.github.com/parent' }]
    },
    stats: {
      additions: 10,
      deletions: 2,
      total: 12
    },
    files: [
      {
        filename: 'src/main.ts',
        status: 'modified',
        additions: 10,
        deletions: 2,
        changes: 12,
        blob_url: 'https://github.com/org/repo/blob/abc/src/main.ts',
        raw_url: 'https://github.com/org/repo/raw/abc/src/main.ts',
        contents_url: 'https://api.github.com/repos/org/repo/contents/src/main.ts',
        patch: '@@ -1,2 +1,10 @@\n' + 'x'.repeat(20000)
      }
    ],
    ...overrides
  };
}

test('sanitizeCommitDetail drops patch and urls but keeps the fields the stats read', () => {
  const slimmed = sanitizeCommitDetail(fullApiCommitDetail(), '2026-04-30T12:00:00.000Z');

  assert.equal(slimmed.sha, 'abc123');
  assert.deepEqual(slimmed.parents, [{ sha: 'parent-sha' }]);
  assert.deepEqual(slimmed.author, { login: 'rhanka' });
  assert.deepEqual(slimmed.committer, { login: 'rhanka' });
  assert.deepEqual(slimmed.stats, { additions: 10, deletions: 2, total: 12 });
  assert.deepEqual(slimmed.files, [
    {
      filename: 'src/main.ts',
      status: 'modified',
      additions: 10,
      deletions: 2,
      changes: 12
    }
  ]);
  assert.equal('patch' in slimmed.files[0], false);
  assert.equal('blob_url' in slimmed.files[0], false);
  assert.equal(slimmed.commit.author.date, '2026-04-29T11:00:00.000Z');
  assert.equal(slimmed.commit.message, 'feat: add stats cache');
  assert.equal(slimmed.fetchedAt, '2026-04-30T12:00:00.000Z');
  assert.equal(JSON.stringify(slimmed).includes('xxx'), false);
});

test('sanitizeCommitDetail truncates a long first commit message line to 200 chars', () => {
  const slimmed = sanitizeCommitDetail(fullApiCommitDetail({
    commit: {
      author: { name: 'Rhanka', email: 'rhanka@example.com', date: '2026-04-29T11:00:00.000Z' },
      message: 'y'.repeat(500)
    }
  }));

  assert.equal(slimmed.commit.message.length, 201);
  assert.equal(slimmed.commit.message.endsWith('…'), true);
});

test('saveCommitDetailsCache and loadCommitDetailsCache roundtrip slimmed entries', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'stats-cache-'));
  const cachePath = path.join(dir, 'commit-details-cache.json');

  try {
    const entries = {
      'org/repo#abc123': sanitizeCommitDetail(fullApiCommitDetail(), '2026-04-30T12:00:00.000Z'),
      'org/repo#def456': sanitizeCommitDetail(fullApiCommitDetail({
        sha: 'def456',
        stats: { additions: 1, deletions: 0, total: 1 },
        files: [{ filename: 'README.md', status: 'added', additions: 1, deletions: 0, changes: 1, patch: 'z'.repeat(20000) }]
      }), '2026-04-30T12:00:00.000Z')
    };

    await saveCommitDetailsCache({
      schemaVersion: commitCacheSchemaVersion,
      updatedAt: '2026-04-30T12:00:00.000Z',
      entries
    }, cachePath);

    const raw = await readFile(cachePath, 'utf8');
    assert.equal(raw.includes('\n  '), false, 'cache is written compact, without indentation');

    const loaded = await loadCommitDetailsCache(cachePath);
    assert.equal(loaded.schemaVersion, commitCacheSchemaVersion);
    assert.deepEqual(loaded.entries, entries);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('loadCommitDetailsCache slims a legacy fat cache entry on load', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'stats-cache-'));
  const cachePath = path.join(dir, 'commit-details-cache.json');

  try {
    const legacy = {
      schemaVersion: commitCacheSchemaVersion,
      updatedAt: '2026-04-30T12:00:00.000Z',
      entries: {
        'org/repo#abc123': {
          ...fullApiCommitDetail(),
          fetchedAt: '2026-04-29T11:00:00.000Z'
        }
      }
    };
    const { writeFile } = await import('node:fs/promises');
    await writeFile(cachePath, JSON.stringify(legacy));

    const loaded = await loadCommitDetailsCache(cachePath);
    const entry = loaded.entries['org/repo#abc123'];

    assert.equal(entry.files[0].patch, undefined);
    assert.equal(entry.files[0].additions, 10);
    assert.equal(entry.author.login, 'rhanka');
    assert.equal(entry.fetchedAt, '2026-04-29T11:00:00.000Z');
    assert.deepEqual(entry.parents, [{ sha: 'parent-sha' }]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('saveCommitDetailsCache streams 60000 entries with 20 kB patches without RangeError', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'stats-cache-'));
  const cachePath = path.join(dir, 'commit-details-cache.json');

  try {
    const patch = 'p'.repeat(20000);
    const entries = {};
    for (let index = 0; index < 60000; index += 1) {
      const sha = `sha-${index}`;
      entries[`org/repo#${sha}`] = {
        sha,
        parents: [{ sha: 'base' }],
        commit: {
          author: { name: 'Rhanka', email: 'rhanka@example.com', date: '2026-04-29T11:00:00.000Z' },
          message: 'chore: refresh profile stats'
        },
        stats: { additions: 1, deletions: 1, total: 2 },
        files: [{ filename: 'src/main.ts', status: 'modified', additions: 1, deletions: 1, changes: 2, patch }],
        fetchedAt: '2026-04-30T12:00:00.000Z'
      };
    }

    const cache = {
      schemaVersion: commitCacheSchemaVersion,
      updatedAt: '2026-04-30T12:00:00.000Z',
      entries
    };

    // The previous implementation built one indented JSON string for the whole
    // cache (~1.2 GB here) and died with RangeError: Invalid string length.
    assert.throws(() => JSON.stringify(cache, null, 2), RangeError);

    await saveCommitDetailsCache(cache, cachePath);

    const { size } = await stat(cachePath);
    assert.equal(size > 500 * 1024 * 1024, true);

    // A cache file this large cannot be read back as a single string; loading
    // must degrade to an empty envelope instead of throwing.
    const loaded = await loadCommitDetailsCache(cachePath);
    assert.deepEqual(loaded.entries, {});
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('saveCommitDetailsCache and loadCommitDetailsCache roundtrip 60000 slimmed entries', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'stats-cache-'));
  const cachePath = path.join(dir, 'commit-details-cache.json');

  try {
    const entries = {};
    for (let index = 0; index < 60000; index += 1) {
      const sha = `sha-${index}`;
      entries[`org/repo#${sha}`] = sanitizeCommitDetail({
        sha,
        parents: [{ sha: 'base' }],
        commit: {
          author: { name: 'Rhanka', email: 'rhanka@example.com', date: '2026-04-29T11:00:00.000Z' },
          message: 'chore: refresh profile stats'
        },
        stats: { additions: 1, deletions: 1, total: 2 },
        files: [{ filename: 'src/main.ts', status: 'modified', additions: 1, deletions: 1, changes: 2, patch: 'p'.repeat(20000) }]
      }, '2026-04-30T12:00:00.000Z');
    }

    await saveCommitDetailsCache({
      schemaVersion: commitCacheSchemaVersion,
      updatedAt: '2026-04-30T12:00:00.000Z',
      entries
    }, cachePath);

    const loaded = await loadCommitDetailsCache(cachePath);
    assert.equal(Object.keys(loaded.entries).length, 60000);
    assert.deepEqual(loaded.entries['org/repo#sha-59999'], entries['org/repo#sha-59999']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
