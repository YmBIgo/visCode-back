import fs from "fs/promises";

import { convertToFeatureAnalysisResult, convertToRandomIdGroupResult, convertToSimpleTree, convertToTreePatch, generateTreeByOperation, getTreeDiff, mergeTree, traverseTree, type GroupResult, type Tree } from "./converter/tree.js";
import { openAIClient } from "./llm/openai.js";
import { ANALYZE_FEATURE_BY_CODE_PROMPT, GENERATE_FEATURE_TREE_PATCH_PROMPT, GENERATE_FEATURE_TREE_PROMPT, SPLIT_FEATURE_TREE_2_PROMPT, SPLIT_FEATURE_TREE_PROMPT } from "./prompt/tree.js";
import { getCommitHistory, getOneCommit } from "./utils/process.js";

const MAX_COMMITS_TO_PROCESS = 1099;
const HISTORY_SPLIT_COUNT = 16;
const ANALYSIS_CHUNK_SIZE = 16;

type CommitAnalysis = {
  files: string[];
  fileNames: string[];
  analysis: ReturnType<
    typeof convertToFeatureAnalysisResult
  >;
};

export const normalizeGroup = (
  group: GroupResult,
  shaIndexMap: Map<string, number>,
): GroupResult => {
  const children = Array.from(new Set(group.children));

  const indices = children.map(sha => {
    const index = shaIndexMap.get(sha);

    if (index === undefined) {
      throw new Error(`Unknown commit SHA: ${sha}`);
    }

    return index;
  });

  if (indices.length === 0) {
    throw new Error("Group has no children");
  }

  const startIndex = Math.min(...indices);
  const endIndex = Math.max(...indices);

  if (endIndex - startIndex + 1 !== indices.length) {
    throw new Error("Group contains non-contiguous commits");
  }

  return {
    ...group,
    startIndex,
    endIndex,
    children: children.sort(
      (a, b) => shaIndexMap.get(a)! - shaIndexMap.get(b)!
    )
  };
};

export const mergeHistoryGroups = (
  groups: GroupResult[],
  newGroups: GroupResult[],
  shaIndexMap: Map<string, number>,
  currentShas: string[],
): GroupResult[] => {
  const latestGroup = groups.at(-1);
  const firstGroup = newGroups[0];

  //   新規コミットの重複・欠落・順序を検証
  //   const outputShas = newGroups.flatMap(g => g.children);

  //   if (
  //     outputShas.length !== currentShas.length ||
  //     outputShas.some((sha, i) => sha !== currentShas[i])
  //   ) {
  //     // throw new Error("Invalid commit coverage");
  //     console.error("Invalid commit coverage");
  //     return groups;
  //   }

  let result: GroupResult[];

  // 直前のグループを拡張する場合
  if (
    latestGroup &&
    firstGroup &&
    latestGroup.name === firstGroup.name
  ) {
    const mergedGroup = normalizeGroup(
      {
        ...latestGroup,
        name: firstGroup.name,
        description: firstGroup.description,
        children: [
          ...latestGroup.children,
          ...firstGroup.children
        ]
      },
      shaIndexMap
    );

    result = [
      ...groups.slice(0, -1),
      mergedGroup,
      ...newGroups.slice(1).map(
        g => normalizeGroup(g, shaIndexMap)
      )
    ];
  } else {
    // 新規グループとして追加する場合
    result = [
      ...groups,
      ...newGroups.map(
        g => normalizeGroup(g, shaIndexMap)
      )
    ];
  }

  const ids = result.map(g => g.id);

  if (new Set(ids).size !== ids.length) {
    throw new Error("Duplicate group IDs");
  }

  return result;
};

async function main(gitPath: string, owner: string, repo: string) {
  const commitHistory = (await getCommitHistory(gitPath)).reverse();
  if (commitHistory.length === 0) {
    console.error("No commits found");
    return;
  }
  const now = Date.now();
  const outputFilePath = `data/${repo}/1796990797580`
  // const outputFilePath = `data/${repo}/${now}`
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
  let history: { commit: string, functionGraph: Tree }[] = [];
  const analysisMap: Record<
    string,
    CommitAnalysis
  > = {};

  const targetCommits = commitHistory.slice(
    0,
    MAX_COMMITS_TO_PROCESS
  );

  const commitHistoryChunk = [];

  for (
    let i = 0;
    i < targetCommits.length;
    i += ANALYSIS_CHUNK_SIZE
  ) {
    commitHistoryChunk.push(
      targetCommits.slice(i, i + ANALYSIS_CHUNK_SIZE)
    );
  }

  for (const [chunkIndex, commitChunk] of
    commitHistoryChunk.entries()) {
    await Promise.all(
      commitChunk.map(async (commit, index) => {
        const commitIndex =
          chunkIndex * ANALYSIS_CHUNK_SIZE + index;
        if (!commit?.sha) {
          throw new Error("Invalid commit");
        }

        // 機能状態木が生成済みならq1も不要
        try {
          await fs.access(
            `${outputFilePath}/functionGraph_${commitIndex}.json`
          );
          return;
        } catch {
          // 未生成の場合は分析を実行
        }

        const commitContent = await getOneCommit(
          owner,
          repo,
          commit.sha
        );

        const files = commitContent.files.map(
          (file: any) => {
            return `[${commit.sha}]
<${file.status ?? "unknown"}> ${file.filename ?? "unknown"}
${file.patch ?? "unknown"}`;
          }
        );

        console.log(
          "Start Analysis:",
          commitIndex,
          commit.sha
        );

        const q1String = await openAIClient.getResponse(
          files.join("\n\n"),
          ANALYZE_FEATURE_BY_CODE_PROMPT(repo),
          false,
          1,
          "gpt-6-luna",
          undefined,
          true
        );

        analysisMap[commit.sha] = {
          files,
          fileNames: Array.from(
            new Set(
              commitContent.files
                .map((file: any) => file.filename as string)
                .filter(Boolean)
            )
          ),
          analysis: convertToFeatureAnalysisResult(
            JSON.parse(q1String)
          )
        }

        console.log(
          "Finished Analysis:",
          commitIndex
        );
      }));
  }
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
    let files;
    let fileNames: string[] = [];
    let q1;
    if (!analysisMap[commit.sha] && !analysisMap[commit.sha]?.analysis) {
      const commitContent = await getOneCommit(owner, repo, commit.sha);
      files = commitContent.files.map((file: any) => {
        return `<${file.status ?? "unknown"}> ${file.filename ?? "unknown"}
${file.patch ?? "unknown"}`;
      });
      fileNames = Array.from(
        new Set(
          commitContent.files.map((file: any) => file.filename as string).filter(Boolean)
        )
      ) as string[];
      console.log("Start Analysis for commit:", commit.sha, "at depth:", depth)
      const q1String = await openAIClient.getResponse(
        files.join("\n\n"),
        ANALYZE_FEATURE_BY_CODE_PROMPT(repo),
        false,
        1,
        "gpt-6-luna",
        undefined,
        true
      );
      try {
        q1 = JSON.parse(q1String);
        q1 = convertToFeatureAnalysisResult(q1);
      } catch (error) {
        console.error("Failed to parse AI response:", error);
        return;
      }
    } else {
      files = analysisMap[commit.sha]?.files || [];
      fileNames = analysisMap[commit.sha]?.fileNames || [];
      q1 = analysisMap[commit.sha]?.analysis;
    }
    console.log("Start Feature Tree Generation for commit:", commit.sha, "at depth:", depth);
    // GENERATE_FEATURE_TREE_PATCH_PROMPTを使った機能状態木の変更操作生成にする
    const MAX_RETRIES = 10;
    const basePrompt = `## コード
    ${files.join("\n\n")}
## 現在のファイル一覧
${fileNames.join("\n")}

## 現在の機能状態木
${JSON.stringify(convertToSimpleTree(functionGraph), null, 2)}

## コードの変更機能分析結果
${JSON.stringify(q1, null, 2)}`;
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    try {
      const q2Prompt = basePrompt;
      const q2String = await openAIClient.getResponse(
        q2Prompt,
        GENERATE_FEATURE_TREE_PATCH_PROMPT(repo),
        false,
        1,
        "gpt-6-luna",
        undefined,
        true
      );
      const operations = convertToTreePatch(JSON.parse(q2String));
      functionGraph = generateTreeByOperation(functionGraph, operations);
      break;
    } catch (error) {
      console.error(
        `Feature tree generation failed (${attempt + 1}/${MAX_RETRIES}):`,
        error
      );
      if (attempt === MAX_RETRIES - 1) {
        throw new Error(
          `Failed to generate feature tree for ${commit.sha}: ${error}`
        );
      }
    }
  }

    // 旧バージョン：いちいちLLMで状態木を再生成していた...
    // const MAX_RETRIES = 10;
    // const basePrompt = `## コード
    // ${files.join("\n\n")}

    // ## 現在の機能状態木
    // ${JSON.stringify(convertToSimpleTree(functionGraph), null, 2)}

    // ## コードの変更機能分析結果
    // ${JSON.stringify(q1, null, 2)}`;
    // let previousError = "";
    // for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    //   try {
    //     const q2Prompt = previousError
    //       ? `${basePrompt}

    // ## 前回の生成エラー
    // ${previousError}

    // 上記のエラーを解消して、機能状態木を再生成してください。`
    //       : basePrompt;

    //     const q2String = await openAIClient.getResponse(
    //       q2Prompt,
    //       GENERATE_FEATURE_TREE_PROMPT(repo),
    //       false,
    //       1,
    //       "gpt-6-luna",
    //       "medium",
    //       true
    //     );
    //     const q2 = convertToSimpleTree(
    //       JSON.parse(q2String)
    //     );
    //     functionGraph = mergeTree(
    //       q2,
    //       functionGraph,
    //       fileNames,
    //       commit.sha
    //     );
    //     break;
    //   } catch (error) {
    //     previousError =
    //       error instanceof Error
    //         ? error.message
    //         : String(error);
    //     console.error(
    //       `Feature tree generation failed (${attempt + 1}/${MAX_RETRIES}):`,
    //       previousError
    //     );
    //     if (attempt === MAX_RETRIES - 1) {
    //       throw new Error(
    //         `Failed to generate feature tree for ${commit.sha}: ${previousError}`
    //       );
    //     }
    //   }
    // }
    console.log("Finished processing commit:", commit.sha, "at depth:", depth);
    history.push({
      commit: commit.sha,
      functionGraph: structuredClone(functionGraph)
    });
    await fs.writeFile(`${outputFilePath}/functionGraph_${depth}.json`, JSON.stringify(functionGraph, null, 2));
    depth++;
  }
  const shaIndexMap = new Map<string, number>(
    history.map((h, index) => [h.commit, index])
  );

  let groups: GroupResult[] = [];

  for (
    let i = 0;
    i < history.length;
    i += HISTORY_SPLIT_COUNT
  ) {
    console.log("Processing history:", i);

    let prevHistory = history.slice(
      i - 1,
      i
    )[0];
    const currentHistory = history.slice(
      i,
      i + HISTORY_SPLIT_COUNT
    );

    const currentShas = currentHistory.map(h => h.commit);

    const latestGroup = groups.at(-1) ?? null;

    const fixedCurrentHistory = currentHistory.map(ch => {
      const treeCopy = structuredClone(ch.functionGraph);
      if (!prevHistory) {
        console.log("No previous history for commit", ch.commit);
        return {
          commit: ch.commit,
          treeDiff: []
        };
      }
      const diff = getTreeDiff(
        prevHistory?.functionGraph ?? null,
        treeCopy
      );
      console.log("Tree diff for commit", ch.commit);
      prevHistory = ch;
      return {
        commit: ch.commit,
        treeDiff: diff
      };
    });

    const prompt = `## 既存の最新の開発履歴グループ
${JSON.stringify(latestGroup, null, 2)}

## 現在のコミット履歴
${JSON.stringify(fixedCurrentHistory, null, 2)}

## 結果に入れていいSHA一覧
${currentShas.join("\n")}`;

    const q3String = await openAIClient.getResponse(
      prompt,
      SPLIT_FEATURE_TREE_2_PROMPT(repo),
      false,
      1,
      "gpt-6.1-terra",
      undefined,
      true
    );

    try {
      const q3 = JSON.parse(q3String);

      const q3Groups: GroupResult[] =
        q3.groups.map(convertToRandomIdGroupResult);

      groups = mergeHistoryGroups(
        groups,
        q3Groups,
        shaIndexMap,
        currentShas
      );

    } catch (error) {
      console.error(
        "Failed to process grouping:",
        error
      );
      return;
    }
    console.log("Finished processing history:", i);
  }

  await fs.writeFile(
    `${outputFilePath}/groups_${now}.json`,
    JSON.stringify(groups, null, 2)
  );
  console.log("Finished processing all commits for repository:", repo);
}

const gitPath = "seed/mysql";
const owner = "mysqljs";
const repo = "mysql";

main(gitPath, owner, repo);