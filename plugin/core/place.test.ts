import { describe, test, expect } from 'claude-code/testing';
import type { Runner } from './git.ts';
import { gitPlace, originFromRemote, repoFromRemote } from './place.ts';

describe('originFromRemote (#1396)', () => {
  test('is the repository name alone, for ssh, https and local origins, with or without .git', () => {
    expect(originFromRemote('git@github.com:acme/app.git')).toBe('app');
    expect(originFromRemote('https://github.com/acme/Podium')).toBe('Podium');
    expect(originFromRemote('https://github.com/acme/app.git/\n')).toBe('app');
    expect(originFromRemote('/srv/git/podium.git')).toBe('podium');
    expect(originFromRemote('ssh://git@host:22/team/sub/web.api_2.git')).toBe('web.api_2');
  });
  test('is null for no origin, a bare word, a name that is not ASCII or is only dots, and one that is too long', () => {
    expect(originFromRemote(null)).toBeNull();
    expect(originFromRemote(undefined)).toBeNull();
    expect(originFromRemote('')).toBeNull();
    expect(originFromRemote('app')).toBeNull();
    expect(originFromRemote('https://host/acme/café.git')).toBeNull();
    expect(originFromRemote('https://host/acme/..')).toBeNull();
    expect(originFromRemote(`https://host/acme/${'a'.repeat(101)}`)).toBeNull();
  });
});

describe('repoFromRemote', () => {
  test('reads owner/name from ssh and https origins, with or without .git', () => {
    expect(repoFromRemote('git@github.com:acme/app.git')).toBe('acme/app');
    expect(repoFromRemote('https://github.com/acme/app')).toBe('acme/app');
    expect(repoFromRemote('https://github.com/acme/app.git/\n')).toBe('acme/app');
  });
  test('gives null for nothing or for text that is no remote', () => {
    expect(repoFromRemote(null)).toBeNull();
    expect(repoFromRemote(undefined)).toBeNull();
    expect(repoFromRemote('')).toBeNull();
    expect(repoFromRemote('app')).toBeNull();
  });
});

const runner = (answers: Record<string, string>): Runner => async (argv) => {
  const out = answers[argv.join(' ')];
  return out === undefined ? { exitCode: 1, stdout: '' } : { exitCode: 0, stdout: out };
};

describe('gitPlace', () => {
  test('is the parent of the git common dir, so a worktree reports its main checkout, and owner/name from origin', async () => {
    const run = runner({
      'git rev-parse --path-format=absolute --git-common-dir': '/work/app/.git\n',
      'git config --get remote.origin.url': 'git@github.com:acme/app.git\n',
    });
    expect(await gitPlace(run, '/work/app/.claude/worktrees/x')).toEqual({ projectRoot: '/work/app', repoName: 'acme/app', originRepo: 'app' });
  });
  test('uses the folder name when there is no origin', async () => {
    const run = runner({ 'git rev-parse --path-format=absolute --git-common-dir': '/work/app/.git' });
    // The folder's name is for display only: it is never the repository's, so a folder with no origin has no project.
    expect(await gitPlace(run, '/work/app')).toEqual({ projectRoot: '/work/app', repoName: 'app', originRepo: null });
  });
  test('uses a bare repository folder as it is, without the trailing slash', async () => {
    const run = runner({ 'git rev-parse --path-format=absolute --git-common-dir': '/srv/app.git/' });
    expect(await gitPlace(run, '/srv/app.git')).toEqual({ projectRoot: '/srv/app.git', repoName: 'app.git', originRepo: null });
  });
  test('falls back to the directory itself outside a repository', async () => {
    expect(await gitPlace(runner({}), '/tmp/scratch')).toEqual({ projectRoot: '/tmp/scratch', repoName: 'scratch', originRepo: null });
  });
  test('is the submodule\'s own top level inside a submodule, whose common dir is under the superproject', async () => {
    const run = runner({
      'git rev-parse --path-format=absolute --git-common-dir': '/work/super/.git/modules/sub\n',
      'git rev-parse --show-toplevel': '/work/super/sub\n',
      'git config --get remote.origin.url': 'git@github.com:acme/sub.git\n',
    });
    expect(await gitPlace(run, '/work/super/sub/src')).toEqual({ projectRoot: '/work/super/sub', repoName: 'acme/sub', originRepo: 'sub' });
    const noTop = runner({ 'git rev-parse --path-format=absolute --git-common-dir': '/work/super/.git/modules/sub\n' });
    expect(await gitPlace(noTop, '/work/super/sub/src')).toEqual({ projectRoot: '/work/super/sub/src', repoName: 'src', originRepo: null });
  });
});
