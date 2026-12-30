import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  containsCommit,
  ensureSourceBranch,
  readSourceRevision,
} from '../../../src/services/source-upload/revision';

let directory = '';
let repo = '';

function git(...args: string[]): string {
  return execFileSync(
    'git',
    ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args],
    { encoding: 'utf8' },
  ).trim();
}

function commit(message: string): string {
  git('commit', '--quiet', '--allow-empty', '-m', message);
  return git('rev-parse', 'HEAD');
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'curlydots-revision-'));
  repo = directory;
  git('init', '--quiet', '--initial-branch=main', 'repo');
  repo = join(directory, 'repo');
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

describe('readSourceRevision', () => {
  it('reads branch and commit of a normal checkout', () => {
    const head = commit('one');

    expect(readSourceRevision(repo, {})).toEqual({
      checkoutBranch: 'main',
      ciBranch: null,
      commit: head,
    });
  });

  const github = { GITHUB_ACTIONS: 'true', GITHUB_REF_TYPE: 'branch', GITHUB_REF_NAME: 'main' };
  it.each([
    ['GitHub Actions', github, 'GITHUB_SHA', 'main'],
    ['a GitHub tag', { ...github, GITHUB_REF_TYPE: 'tag' }, 'GITHUB_SHA', null],
    [
      'a GitHub pull request',
      { ...github, GITHUB_HEAD_REF: 'main' },
      'GITHUB_SHA',
      'main (pull request)',
    ],
    ['GitLab CI', { GITLAB_CI: 'true', CI_COMMIT_BRANCH: 'main' }, 'CI_COMMIT_SHA', 'main'],
    [
      'a GitLab merge request',
      { GITLAB_CI: 'true', CI_MERGE_REQUEST_SOURCE_BRANCH_NAME: 'main' },
      'CI_COMMIT_SHA',
      'main (pull request)',
    ],
    ['CircleCI', { CIRCLECI: 'true', CIRCLE_BRANCH: 'main' }, 'CIRCLE_SHA1', 'main'],
    [
      'Bitbucket',
      { BITBUCKET_BUILD_NUMBER: '1', BITBUCKET_BRANCH: 'main' },
      'BITBUCKET_COMMIT',
      'main',
    ],
    ['another CI service', { CURLYDOTS_SOURCE_BRANCH: 'main' }, 'IGNORED', 'main'],
    ['no CI service', {}, 'IGNORED', null],
  ])(
    'reads the branch of a detached checkout from %s',
    (_name, environment, commitName, branch) => {
      const head = commit('one');
      git('checkout', '--quiet', '--detach');

      expect(readSourceRevision(repo, { ...environment, [commitName]: head })).toEqual({
        checkoutBranch: null,
        ciBranch: branch,
        commit: head,
      });
    },
  );

  it('does not trust the CI branch when another commit is checked out', () => {
    commit('one');
    git('checkout', '--quiet', '--detach');

    expect(readSourceRevision(repo, { ...github, GITHUB_SHA: 'f'.repeat(40) }).ciBranch).toBeNull();
  });

  it('uses the stated branch and commit without a .git directory, and refuses a contradiction', () => {
    const stated = { CURLYDOTS_SOURCE_BRANCH: 'main', CURLYDOTS_SOURCE_COMMIT: 'a'.repeat(40) };

    expect(readSourceRevision(directory, stated)).toEqual({
      checkoutBranch: null,
      ciBranch: 'main',
      commit: 'a'.repeat(40),
    });
    expect(() =>
      readSourceRevision(directory, { ...github, ...stated, GITHUB_REF_NAME: 'x' }),
    ).toThrow('CI reports the branch "x"');
  });
});

it.each([
  ['main', null, 'main', null],
  [null, 'main', 'main', null],
  ['main', 'main', 'main', null],
  ['feature', null, 'main', 'This is branch "feature"'],
  [null, null, 'main', 'is unknown'],
  ['main', 'feature', 'main', 'CI reports "feature"'],
  ['feature', 'main', 'main', 'CI reports "main"'],
  // A CDN project has no source branch.
  ['feature', 'other', null, null],
])('checks checkout %p and CI %p against %p', (checkoutBranch, ciBranch, sourceBranch, message) => {
  const check = () => ensureSourceBranch({ checkoutBranch, ciBranch, commit: null }, sourceBranch);

  if (message === null) expect(check).not.toThrow();
  else expect(check).toThrow(message);
});

it('knows whether a commit is part of the checkout, and admits when it cannot tell', () => {
  const first = commit('one');
  const second = commit('two');

  expect(containsCommit(repo, null)).toBeNull();
  expect(containsCommit(repo, first)).toBe(true);
  expect(containsCommit(repo, second)).toBe(true);
  expect(containsCommit(repo, 'f'.repeat(40))).toBeNull();

  git('clone', '--quiet', '--depth', '1', `file://${repo}`, join(directory, 'shallow'));
  expect(containsCommit(join(directory, 'shallow'), first)).toBeNull();

  git('checkout', '--quiet', first);
  expect(containsCommit(repo, second)).toBe(false);
});
