import { spawnSync } from 'node:child_process';

export interface SourceRevision {
  /** Null for a detached checkout or outside of Git. */
  checkoutBranch: string | null;
  /** The branch a CI service names as the source of its run. */
  ciBranch: string | null;
  commit: string | null;
}

interface CiSource {
  branch: string | undefined;
  commit: string | undefined;
}

type Environment = Record<string, string | undefined>;

function git(repoPath: string, ...args: string[]): { status: number | null; output: string } {
  const result = spawnSync('git', ['-C', repoPath, ...args], { encoding: 'utf8' });
  return { status: result.status, output: (result.stdout ?? '').trim() };
}

/**
 * A tag names no branch. A pull request gets a name no branch can have: it is not merged yet, and one
 * from a fork can come from a branch that is called like the source branch here.
 */
function detectCi(environment: Environment): CiSource | null {
  const env = (name: string) => environment[name] || undefined;
  const pullRequest = (name: string) => (env(name) ? `${env(name)} (pull request)` : undefined);

  if (env('GITHUB_ACTIONS')) {
    return {
      branch:
        pullRequest('GITHUB_HEAD_REF') ??
        (env('GITHUB_REF_TYPE') === 'branch' ? env('GITHUB_REF_NAME') : undefined),
      commit: env('GITHUB_SHA'),
    };
  }
  if (env('GITLAB_CI')) {
    return {
      branch: pullRequest('CI_MERGE_REQUEST_SOURCE_BRANCH_NAME') ?? env('CI_COMMIT_BRANCH'),
      commit: env('CI_COMMIT_SHA'),
    };
  }
  if (env('CIRCLECI')) {
    return { branch: env('CIRCLE_BRANCH'), commit: env('CIRCLE_SHA1') };
  }
  if (env('BITBUCKET_BUILD_NUMBER')) {
    return { branch: env('BITBUCKET_BRANCH'), commit: env('BITBUCKET_COMMIT') };
  }
  return null;
}

/**
 * Reads branch and commit from the checkout and the CI service. Other CI services set
 * CURLYDOTS_SOURCE_BRANCH, and CURLYDOTS_SOURCE_COMMIT when the checkout has no .git directory.
 */
export function readSourceRevision(
  repoPath: string,
  environment: Environment = process.env,
): SourceRevision {
  const head = git(repoPath, 'rev-parse', '--verify', 'HEAD');
  const branch = git(repoPath, 'symbolic-ref', '--short', '--quiet', 'HEAD');
  const headCommit = head.status === 0 ? head.output : null;
  const checkoutBranch = branch.status === 0 ? branch.output : null;

  const ci = detectCi(environment);
  const statedBranch = environment.CURLYDOTS_SOURCE_BRANCH?.trim() || undefined;
  if (statedBranch && ci?.branch && statedBranch !== ci.branch) {
    throw new Error(
      `CURLYDOTS_SOURCE_BRANCH is "${statedBranch}", but CI reports the branch "${ci.branch}". Nothing was written.`,
    );
  }

  // A detached checkout of another commit than the one CI runs for can come from any branch.
  const isOtherCommit =
    checkoutBranch === null &&
    headCommit !== null &&
    ci?.commit !== undefined &&
    ci.commit !== headCommit;

  return {
    checkoutBranch,
    ciBranch: statedBranch ?? (isOtherCommit ? null : (ci?.branch ?? null)),
    commit: headCommit ?? (environment.CURLYDOTS_SOURCE_COMMIT?.trim() || null),
  };
}

/**
 * Stops before the scan. The server repeats this check, because it cannot rely on the client.
 */
export function ensureSourceBranch(revision: SourceRevision, sourceBranch: string | null): void {
  if (sourceBranch === null) return;

  const { checkoutBranch, ciBranch } = revision;
  if (checkoutBranch !== null && ciBranch !== null && checkoutBranch !== ciBranch) {
    throw new Error(
      `The checkout is on branch "${checkoutBranch}", but CI reports "${ciBranch}". Nothing was written. This project only accepts "${sourceBranch}".`,
    );
  }

  const branch = ciBranch ?? checkoutBranch;
  if (branch === null) {
    throw new Error(
      `The branch of this checkout is unknown. Nothing was written. This project only accepts "${sourceBranch}": check it out, or run the command in a CI job for that branch. If your CI service is not detected, set CURLYDOTS_SOURCE_BRANCH to the branch it builds.`,
    );
  }
  if (branch !== sourceBranch) {
    throw new Error(
      `This is branch "${branch}", but the project only accepts its source branch "${sourceBranch}". Nothing was written. Run the command there after merging, or change the base branch in the project settings.`,
    );
  }
}

/**
 * Whether the checkout contains the commit synced last. Null when its history cannot tell, as in a
 * shallow clone, where a missing commit proves nothing.
 */
export function containsCommit(repoPath: string, commit: string | null): boolean | null {
  if (commit === null) return null;

  const { status } = git(repoPath, 'merge-base', '--is-ancestor', commit, 'HEAD');
  if (status === 0) return true;
  if (status !== 1) return null;

  return git(repoPath, 'rev-parse', '--is-shallow-repository').output === 'false' ? false : null;
}
