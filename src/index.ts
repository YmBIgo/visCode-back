import fs from "fs/promises";

import { convertToFeatureAnalysisResult, convertToSimpleTree, mergeTree, type Tree } from "./converter/tree.js";
import { openAIClient } from "./llm/openai.js";
import { ANALYZE_FEATURE_BY_CODE_PROMPT, GENERATE_FEATURE_TREE_PROMPT } from "./prompt/tree.js";
import { getCommitHistory, getOneCommit } from "./utils/process.js";

const MAX_COMMITS_TO_PROCESS = 3;

async function main(gitPath: string, owner: string, repo: string) {
  const commitHistory = (await getCommitHistory(gitPath)).reverse();
  if (commitHistory.length === 0) {
    console.error("No commits found");
    return;
  }
  const now = Date.now();
  const outputFilePath = `data/${repo}/${now}`
  try {
    await fs.mkdir(outputFilePath, { recursive: true });
  } catch (error) {
    console.error("Failed to create output directory:", error);
    return;
  }
  let functionGraph: Tree = {
    id: crypto.randomUUID(),
    name: `${repo}の機能状態木`,
    description: `${repo}の機能状態木`,
    files: [],
    shas: [],
    children: []
  };
  let depth = 0;
  console.log("Start processing commits for repository:", repo)
  for (const commit of commitHistory.slice(0, MAX_COMMITS_TO_PROCESS)) {
    if (!commit || !commit.sha) {
      console.error("Invalid commit found");
      return;
    }
    const commitContent = await getOneCommit(owner, repo, commit.sha);
    const files = commitContent.files.map((file: any) => {
      return `<${file.status ?? "unknown"}> ${file.filename ?? "unknown"}
${file.patch ?? "unknown"}`;
    });
    const fileNames = Array.from(
      new Set(
        commitContent.files.map((file: any) => file.filename as string).filter(Boolean)
      )
    ) as string[];
    console.log("Start Analysis for commit:", commit.sha, "at depth:", depth)
    const q1String = await openAIClient.getResponse(
      files.join("\n\n"),
      ANALYZE_FEATURE_BY_CODE_PROMPT(repo),
      false
    );
    let q1;
    try {
      q1 = JSON.parse(q1String);
      q1 = convertToFeatureAnalysisResult(q1);
    } catch (error) {
      console.error("Failed to parse AI response:", error);
      return;
    }
    console.log("Start Feature Tree Generation for commit:", commit.sha, "at depth:", depth);
    const q2Prompt = `## コード
${files.join("\n\n")}
## 現在の機能状態木
${JSON.stringify(convertToSimpleTree(functionGraph), null, 2)}
## コードの変更機能分析結果
${JSON.stringify(q1, null, 2)}`
    const q2String = await openAIClient.getResponse(
      q2Prompt,
      GENERATE_FEATURE_TREE_PROMPT(repo),
      false
    );
    let q2;
    try {
      q2 = JSON.parse(q2String);
      q2 = convertToSimpleTree(q2);
      functionGraph = mergeTree(q2, functionGraph, fileNames, commit.sha);
    } catch (error) {
      console.error("Failed to parse AI response for feature tree:", error);
      return;
    }
    console.log("Finished processing commit:", commit.sha, "at depth:", depth);
    await fs.writeFile(`${outputFilePath}/functionGraph_${depth}.json`, JSON.stringify(functionGraph, null, 2));
    depth++;
  }
  console.log("Finished processing all commits for repository:", repo);
}

const gitPath = "seed/mysql";
const owner = "mysqljs";
const repo = "mysql";

main(gitPath, owner, repo);