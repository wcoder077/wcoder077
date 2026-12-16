// Reads public GitHub data for the configured user into profile/data/github.json.
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const token = process.env.GITHUB_TOKEN;
if (!token) {
  console.log('GITHUB_TOKEN is not set: skipping the fetch. Cards will use sample data.');
  process.exit(0);
}

const here = (p) => new URL(p, import.meta.url);
const { username } = JSON.parse(await readFile(here('config.json'), 'utf8'));

async function gql(query, variables) {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) throw new Error(`GitHub API answered ${res.status} ${res.statusText}`);
  const body = await res.json();
  if (body.errors?.length) throw new Error(body.errors.map((e) => e.message).join('; '));
  return body.data;
}

const { user } = await gql(
  `query($login: String!) {
    user(login: $login) {
      followers { totalCount }
      pullRequests { totalCount }
      issues { totalCount }
      contributionsCollection {
        contributionYears
        contributionCalendar {
          totalContributions
          weeks { contributionDays { date contributionCount contributionLevel } }
        }
      }
    }
  }`,
  { login: username },
);
if (!user) throw new Error(`GitHub user ${username} was not found`);

// A contributionsCollection covers one year at most, so add up every active year.
let commits = 0;
for (const year of user.contributionsCollection.contributionYears) {
  const data = await gql(
    `query($login: String!, $from: DateTime!, $to: DateTime!) {
      user(login: $login) { contributionsCollection(from: $from, to: $to) { totalCommitContributions } }
    }`,
    { login: username, from: `${year}-01-01T00:00:00Z`, to: `${year}-12-31T23:59:59Z` },
  );
  commits += data.user.contributionsCollection.totalCommitContributions;
}

let repos = 0;
let stars = 0;
const languages = {};
for (let after = null, more = true; more; ) {
  const data = await gql(
    `query($login: String!, $after: String) {
      user(login: $login) {
        repositories(first: 100, after: $after, ownerAffiliations: OWNER, privacy: PUBLIC, isFork: false) {
          totalCount
          pageInfo { hasNextPage endCursor }
          nodes {
            stargazerCount
            languages(first: 50) { edges { size node { name } } }
          }
        }
      }
    }`,
    { login: username, after },
  );
  const page = data.user.repositories;
  repos = page.totalCount;
  for (const repo of page.nodes) {
    stars += repo.stargazerCount;
    for (const { size, node } of repo.languages.edges) languages[node.name] = (languages[node.name] ?? 0) + size;
  }
  more = page.pageInfo.hasNextPage;
  after = page.pageInfo.endCursor;
}

const levels = { NONE: 0, FIRST_QUARTILE: 1, SECOND_QUARTILE: 2, THIRD_QUARTILE: 3, FOURTH_QUARTILE: 4 };
const calendar = user.contributionsCollection.contributionCalendar;
const result = {
  stats: {
    commits,
    prs: user.pullRequests.totalCount,
    issues: user.issues.totalCount,
    stars,
    repos,
    followers: user.followers.totalCount,
  },
  languages,
  calendar: {
    total: calendar.totalContributions,
    days: calendar.weeks.flatMap((w) =>
      w.contributionDays.map((d) => ({ date: d.date, count: d.contributionCount, level: levels[d.contributionLevel] })),
    ),
  },
};

await mkdir(here('data/'), { recursive: true });
await writeFile(here('data/github.json'), JSON.stringify(result, null, 2));
console.log(`Saved data for ${username}: ${commits} commits, ${repos} repos, ${calendar.totalContributions} contributions this year.`);
