import fs from "fs/promises";

import { convertToFeatureAnalysisResult, convertToGroupResult, convertToSimpleTree, mergeTree, traverseTree, type GroupResult, type Tree } from "./converter/tree.js";
import { openAIClient } from "./llm/openai.js";
import { ANALYZE_FEATURE_BY_CODE_PROMPT, GENERATE_FEATURE_TREE_PROMPT, SPLIT_FEATURE_TREE_PROMPT } from "./prompt/tree.js";
import { getCommitHistory, getOneCommit } from "./utils/process.js";
import { convertNumber, convertString } from "./utils/values.js";

const MAX_COMMITS_TO_PROCESS = 16;
const HISTORY_SPLIT_COUNT = 8;

async function main(gitPath: string, owner: string, repo: string) {
  const commitHistory = (await getCommitHistory(gitPath)).reverse();
  if (commitHistory.length === 0) {
    console.error("No commits found");
    return;
  }
  const now = Date.now();
  const outputFilePath = `data/${repo}/1796751264138`
//   const outputFilePath = `data/${repo}/${now}`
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
  let history: {commit: string, functionGraph: Tree}[] = [];
  console.log("Start processing commits for repository:", repo)
  for (const commit of commitHistory.slice(0, MAX_COMMITS_TO_PROCESS)) {
    if (!commit || !commit.sha) {
      console.error("Invalid commit found");
      return;
    }
    try {
      await fs.access(`${outputFilePath}/functionGraph_${depth}.json`);
      console.log("File exists. Skipping processing for this commit.", depth); 
      const currentTree = JSON.parse(await fs.readFile(`${outputFilePath}/functionGraph_${depth}.json`, "utf-8"));
      functionGraph = currentTree;
      history.push({
        commit: commit.sha,
        functionGraph: JSON.parse(JSON.stringify(functionGraph))
      });
      depth++;
      continue;
    } catch (error) {
      console.error("File not exists. Continue normal search...");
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
    history.push({
      commit: commit.sha,
      functionGraph: structuredClone(functionGraph)
    });
    await fs.writeFile(`${outputFilePath}/functionGraph_${depth}.json`, JSON.stringify(functionGraph, null, 2));
    depth++;
  }
  let SplittedHistory = [];
  for (let i = 0; i < history.length; i += HISTORY_SPLIT_COUNT) {
    SplittedHistory.push(history.slice(i, i+HISTORY_SPLIT_COUNT));
  }
  let groups: GroupResult[] = [];
  const latestGroup: GroupResult = {
    id: crypto.randomUUID(),
    name: "",
    description: "",
    startIndex: 0,
    endIndex: 0,
    children: []
  };
  for (let i = 0; i < SplittedHistory.length; i++) {
    console.log("Processing split history group:", i);
    const currentHistory = SplittedHistory[i];
    // remove not included sha from currentHistory using traverseTree
    const currentShas = currentHistory?.map(h => h.commit) ?? [];
    let shaRemovedTrees: Tree[] = []
    currentHistory?.forEach((ch) => {
      const treeCopy = structuredClone(ch.functionGraph);
      traverseTree(treeCopy, (node) => {
        node.shas = node.shas.filter(sha => currentShas.every(h => h === sha));
        if (node.shas.length === 0) {
          node.children = [];
        }
        return node;
      });
      shaRemovedTrees.push(treeCopy);
    });
    const fixedCurrentHistory = currentHistory?.map((ch, index) => ({
      ...ch,
      functionGraph: shaRemovedTrees[index]
    })) ?? [];
    const prompt = `## 既存の最新の開発履歴グループ
${JSON.stringify(latestGroup, null, 2)}
## 現在のコミット履歴
${JSON.stringify(fixedCurrentHistory, null, 2)}
## 結果に入れていいSha一覧
${currentHistory?.map(h => h.commit).join("\n") ?? ""}`
    const q3String = await openAIClient.getResponse(
      prompt,
      SPLIT_FEATURE_TREE_PROMPT(repo),
      false
    );
    try {
      const q3 = JSON.parse(q3String);
      const q3Groups = q3.groups.map(convertToGroupResult);
      const latestq3 = q3Groups[q3Groups.length - 1];
      const firstq3 = q3Groups[0];
      if (latestGroup && firstq3.name === latestGroup.name) {
        const mergedGroup = groups.map((g) => {
          if (g.name === firstq3.name) {
            return {
              ...g,
              startIndex: Math.min(g.startIndex, firstq3.startIndex),
              endIndex: Math.max(g.endIndex, firstq3.endIndex),
              children: Array.from(new Set([...g.children, ...firstq3.children]))
            };
          }
          return g;
        })
        groups = [...mergedGroup, ...q3Groups.slice(1)]
      } else {
        groups = [...groups, ...q3Groups];
      }
      latestGroup.id = convertString(latestq3.id) || crypto.randomUUID();
      latestGroup.name = convertString(latestq3.name);
      latestGroup.description = convertString(latestq3.description);
      latestGroup.startIndex = convertNumber(latestq3.startIndex);
      latestGroup.endIndex = convertNumber(latestq3.endIndex);
      latestGroup.children = (latestq3.children || []).map(convertString);
    } catch (error) {
      console.error("Failed to parse AI response for grouping:", error);
      return;
    }
    console.log("Finished processing split history group:", i);
  }
  await fs.writeFile(`${outputFilePath}/groups.json`, JSON.stringify(groups, null, 2));
  console.log("Finished processing all commits for repository:", repo);
}

const gitPath = "seed/mysql";
const owner = "mysqljs";
const repo = "mysql";

main(gitPath, owner, repo);