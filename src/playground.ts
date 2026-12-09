import fs from "fs/promises";

import { getCommitHistory } from "./utils/process.js";

// save commit sha logs of mysqljs
async function saveCommitLogSha(gitPath: string, owner: string, repo: string) {
  const commitHistory = (await getCommitHistory(gitPath)).reverse();
  if (commitHistory.length === 0) {
    console.error("No commits found");
    return;
  }
  const now = Date.now();
  const outputFilePath = `data/${repo}/${now}`
  try {
    await fs.mkdir(outputFilePath, { recursive: true });
    const commitFilePath = `${outputFilePath}/commits.json`;
    const commitShas = commitHistory.map(commit => commit.sha);
    await fs.writeFile(commitFilePath, JSON.stringify(commitShas, null, 2));
  } catch (error) {
    console.error("Failed to create output directory:", error);
    return;
  }
}

const gitPath = "seed/mysql";
const owner = "mysqljs";
const repo = "mysql";

saveCommitLogSha(gitPath, owner, repo);