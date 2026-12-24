import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');

async function loadConfig() {
  const raw = await readFile(path.join(HERE, 'config.json'), 'utf8');
  return JSON.parse(raw);
}

function daysAgoIso(days) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString();
}

function isoDay(s) {
  return String(s).slice(0, 10);
}

function computeStreaks(weeks) {
  const days = [];
  for (const week of weeks || []) {
    for (const day of week.contributionDays || []) {
      days.push({ date: isoDay(day.date), count: day.contributionCount || 0 });
    }
  }
  days.sort((a, b) => a.date.localeCompare(b.date));

  // longest
  let longest = { days: 0, start: null, end: null };
  let run = { days: 0, start: null, end: null };
  for (const d of days) {
    if (d.count > 0) {
      if (run.days === 0) run.start = d.date;
      run.days += 1;
      run.end = d.date;
      if (run.days > longest.days) longest = { ...run };
    } else {
      run = { days: 0, start: null, end: null };
    }
  }

  // current: allow today to be empty
  let current = { days: 0, start: null, end: null };
  let i = days.length - 1;
  if (i >= 0 && days[i].count === 0) i -= 1;
  for (; i >= 0; i--) {
    const d = days[i];
    if (d.count > 0) {
      current.days += 1;
      current.end = current.end || d.date;
      current.start = d.date;
    } else {
      break;
    }
  }
  if (current.days === 0) current = { days: 0, start: null, end: null };

  return { current, longest };
}

const QUERY = `
query ($login: String!, $from: DateTime!, $to: DateTime!) {
  user(login: $login) {
    followers { totalCount }
    repositories(ownerAffiliations: OWNER, isFork: false, first: 100) {
      totalCount
      nodes {
        name
        stargazerCount
        primaryLanguage { name }
        languages(first: 12, orderBy: { field: SIZE, direction: DESC }) {
          edges { size node { name } }
        }
      }
    }
    contributionsCollection(from: $from, to: $to) {
      totalCommitContributions
      totalPullRequestContributions
      totalIssueContributions
      contributionCalendar {
        totalContributions
        weeks { contributionDays { date contributionCount } }
      }
    }
  }
}`;

async function main() {
  const cfg = await loadConfig();
  const token = process.env.GITHUB_TOKEN;
  if (!token) {
    console.log('No GITHUB_TOKEN set — skipping the fetch. Cards will use sample data.');
    return;
  }
  const login = cfg.username;
  const to = new Date().toISOString();
  const from = daysAgoIso(365);
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'authorization': `bearer ${token}`,
      'user-agent': `${login}-profile-cards`,
    },
    body: JSON.stringify({ query: QUERY, variables: { login, from, to } }),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`GitHub GraphQL ${res.status}: ${text.slice(0, 300)}`);
  }
  let payload;
  try { payload = JSON.parse(text); } catch {
    throw new Error(`GitHub GraphQL returned non-JSON: ${text.slice(0, 200)}`);
  }
  if (payload.errors?.length) {
    throw new Error(`GitHub GraphQL errors: ${JSON.stringify(payload.errors).slice(0, 400)}`);
  }
  const user = payload.data?.user;
  if (!user) throw new Error('GitHub GraphQL: missing data.user');

  const langTotals = new Map();
  let stars = 0;
  const repos = [];
  for (const repo of user.repositories?.nodes || []) {
    if (!repo) continue;
    stars += repo.stargazerCount || 0;
    repos.push({ name: repo.name, stars: repo.stargazerCount || 0, language: repo.primaryLanguage?.name ?? null });
    for (const edge of repo.languages?.edges || []) {
      const name = edge?.node?.name;
      const size = edge?.size || 0;
      if (!name) continue;
      langTotals.set(name, (langTotals.get(name) || 0) + size);
    }
  }
  const languages = [...langTotals.entries()]
    .map(([name, size]) => ({ name, size }))
    .sort((a, b) => b.size - a.size);

  const cal = user.contributionsCollection?.contributionCalendar;
  const weeks = (cal?.weeks || []).map((w) => (w.contributionDays || []).map((d) => ({
    date: isoDay(d.date),
    count: d.contributionCount || 0,
  })));

  const out = {
    fetchedAt: new Date().toISOString(),
    login,
    followers: user.followers?.totalCount || 0,
    repoCount: user.repositories?.totalCount || 0,
    stars,
    commits: user.contributionsCollection?.totalCommitContributions || 0,
    pullRequests: user.contributionsCollection?.totalPullRequestContributions || 0,
    issues: user.contributionsCollection?.totalIssueContributions || 0,
    totalContributions: cal?.totalContributions || 0,
    languages,
    repos,
    calendar: { weeks },
    streaks: computeStreaks(cal?.weeks || []),
  };

  await mkdir(path.join(HERE, 'data'), { recursive: true });
  await writeFile(path.join(HERE, 'data', 'github.json'), JSON.stringify(out, null, 2) + '\n');
  console.log(`Wrote profile/data/github.json for ${login}`);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
