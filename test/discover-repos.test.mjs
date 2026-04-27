import test from 'node:test';
import assert from 'node:assert/strict';
import {
  contributionReposFromGraphql,
  mergeCandidateRepos
} from '../src/discover-repos.mjs';

test('mergeCandidateRepos merges GraphQL repos with manual includes and excludes', () => {
  const repos = mergeCandidateRepos({
    discoveredRepos: ['rhanka/engram', 'rhanka/rhanka'],
    includeRepos: ['matchID-project/deces-dataprep'],
    excludeRepos: ['rhanka/rhanka']
  });

  assert.deepEqual(repos, [
    'matchID-project/deces-dataprep',
    'rhanka/engram'
  ]);
});

test('contributionReposFromGraphql returns repository names from a minimal GraphQL payload', () => {
  const repos = contributionReposFromGraphql({
    user: {
      contributionsCollection: {
        commitContributionsByRepository: [
          { repository: { nameWithOwner: 'rhanka/rhanka' } },
          { repository: { nameWithOwner: 'rhanka/engram' } }
        ]
      }
    }
  });

  assert.deepEqual(repos, ['rhanka/engram', 'rhanka/rhanka']);
});
