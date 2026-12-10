import { convertNumber, convertString } from "../utils/values.js";

export type Tree = {
  id: string;
  name: string;
  description: string;
  files: string[];
  shas: string[];
  children: Tree[];
};

export type SimpleTree = {
  id: string;
  name: string;
  description: string;
  files?: string[];
  children: SimpleTree[];
};

export function convertToTree(data: any): Tree {
  return {
    id: convertString(data.id) || crypto.randomUUID(),
    name: convertString(data.name),
    description: convertString(data.description),
    files: data.files.map(convertString) || [],
    shas: data.shas.map(convertString) || [],
    children: (data.children || []).map(convertToTree)
  };
}

export function convertToSimpleTree(data: any): SimpleTree {
  return {
    id: convertString(data.id) || crypto.randomUUID(),
    name: convertString(data.name),
    description: convertString(data.description),
    files: (data.files || []).map(convertString),
    children: (data.children || []).map(convertToSimpleTree)
  };
}

export function convertToSimpleTreeWithoutFiles(data: any): SimpleTree {
  return {
    id: convertString(data.id) || crypto.randomUUID(),
    name: convertString(data.name),
    description: convertString(data.description),
    children: (data.children || []).map(convertToSimpleTreeWithoutFiles)
  };
}

export const mergeTree = (
  simpleTree: SimpleTree,
  currentTree: Tree | null,
  files: string[],
  sha: string,
): Tree => {
  const fileSet = new Set(files);
  const nodeMap = new Map<string, Tree>();
  const visited = new Set<string>();

  const indexTree = (tree: Tree): void => {
    nodeMap.set(tree.id, tree);
    tree.children.forEach(indexTree);
  };

  if (currentTree) {
    indexTree(currentTree);
  }

  const merge = (node: SimpleTree): Tree => {
    // 木全体でのID重複を検知する
    if (visited.has(node.id)) {
      throw new Error(`Duplicate node ID: ${node.id}`);
    }

    visited.add(node.id);

    const previous = nodeMap.get(node.id);

    const addedFiles = (node.files ?? []).filter(
      file => fileSet.has(file),
    );

    const nextFiles = [
      ...new Set([
        ...(previous?.files ?? []),
        ...addedFiles,
      ]),
    ].sort();

    // simpleTreeの階層構造を正とする
    const children = node.children.map(merge)
      .filter((child): child is Tree => child !== null);

    const filesChanged = nextFiles.some(
      file => fileSet.has(file),
    );

    const childrenChanged = children.some(
      child => child?.shas.includes(sha),
    );

    const changed =
      !previous ||
      previous.name !== node.name ||
      previous.description !== node.description ||
      filesChanged ||
      childrenChanged ||
      JSON.stringify([...previous.files].sort()) !==
        JSON.stringify(nextFiles) ||
      JSON.stringify(previous.children.map(c => c.id)) !==
        JSON.stringify(children.map(c => c?.id));

    const shas = [
      ...new Set([
        ...(previous?.shas ?? []),
        ...(changed ? [sha] : []),
      ]),
    ];

    return {
      id: node.id,
      name: node.name,
      description: node.description,
      files: nextFiles,
      shas,
      children
    };
  };

  const result = merge(simpleTree);
  const deletedNodes = [...nodeMap.values()].filter(
    node => !visited.has(node.id),
  );
  if (deletedNodes.length > 0) {
    throw new Error(
      `Existing nodes disappeared: ${JSON.stringify(
        deletedNodes.map(node => ({
          id: node.id,
          name: node.name,
        }))
      )}`
    );
  }
  return result;
};

// 旧バージョンのmergeTree関数
// export const mergeTree = (
//   simpleTree: SimpleTree,
//   currentTree: Tree | null,
//   files: string[],
//   sha: string,
// ): Tree => {
//   const fileSet = new Set(files);
//   const nodeMap = new Map<string, Tree>();

//   const indexTree = (tree: Tree): void => {
//     nodeMap.set(tree.id, tree);
//     tree.children.forEach(indexTree);
//   };

//   if (currentTree) {
//     indexTree(currentTree);
//   }

//   const merge = (node: SimpleTree): Tree => {
//     const previous = nodeMap.get(node.id);

//     const addedFiles = (node.files ?? []).filter(
//       file => fileSet.has(file),
//     );

//     const nextFiles = [
//       ...new Set([
//         ...(previous?.files ?? []),
//         ...addedFiles,
//       ]),
//     ].sort();

//     // 既存の子ノードを保持する
//     const childrenMap = new Map<string, Tree>(
//       (previous?.children ?? []).map(
//         child => [child.id, child],
//       ),
//     );

//     // 更新された子ノードをマージする
//     for (const child of node.children) {
//       childrenMap.set(child.id, merge(child));
//     }

//     const children = [...childrenMap.values()];

//     const filesChanged = nextFiles.some(
//       file => fileSet.has(file),
//     );

//     const childrenChanged = children.some(
//       child => child.shas.includes(sha),
//     );

//     const changed =
//       !previous ||
//       previous.name !== node.name ||
//       previous.description !== node.description ||
//       filesChanged ||
//       childrenChanged ||
//       JSON.stringify([...previous.files].sort()) !==
//         JSON.stringify(nextFiles) ||
//       JSON.stringify(previous.children.map(c => c.id)) !==
//         JSON.stringify(children.map(c => c.id));

//     const shas = [
//       ...new Set([
//         ...(previous?.shas ?? []),
//         ...(changed ? [sha] : []),
//       ]),
//     ];

//     return {
//       id: node.id,
//       name: node.name,
//       description: node.description,
//       files: nextFiles,
//       shas,
//       children,
//     };
//   };

//   return merge(simpleTree);
// };

export const traverseTree = (tree: Tree, callback: (node: Tree) => void): void => {
  callback(tree);
  tree.children.forEach(child => traverseTree(child, callback));
};

export type FeatureAnalysisResult = {
  added: {
    name: string;
    description: string;
    files: string[];
  }[];
  modified: {
    name: string;
    description: string;
    before: string;
    after: string;
    impact: string;
    files: string[];
  }[];
  removed: {
    name: string;
    description: string;
    impact: string;
    files: string[];
  }[];
};

export function convertToFeatureAnalysisResult(data: any): FeatureAnalysisResult {
  return {
    added: (data.added || []).map((item: any) => ({
      name: convertString(item.name),
      description: convertString(item.description),
      files: (item.files || []).map(convertString)
    })),
    modified: (data.modified || []).map((item: any) => ({
      name: convertString(item.name),
      description: convertString(item.description),
      before: convertString(item.before),
      after: convertString(item.after),
      impact: convertString(item.impact),
      files: (item.files || []).map(convertString)
    })),
    removed: (data.removed || []).map((item: any) => ({
      name: convertString(item.name),
      description: convertString(item.description),
      impact: convertString(item.impact),
      files: (item.files || []).map(convertString)
    }))
  };
}

export type GroupResult = {
  id: string;
  name: string;
  description: string;
  startIndex: number;
  endIndex: number;
  children: string[];
}

export function convertToGroupResult(data: any): GroupResult {
  return {
    id: convertString(data.id) || crypto.randomUUID(),
    name: convertString(data.name),
    description: convertString(data.description),
    startIndex: convertNumber(data.startIndex),
    endIndex: convertNumber(data.endIndex),
    children: (data.children || []).map(convertString)
  };
}

export function convertToRandomIdGroupResult(data: any): GroupResult {
  return {
    id: crypto.randomUUID(),
    name: convertString(data.name),
    description: convertString(data.description),
    startIndex: convertNumber(data.startIndex),
    endIndex: convertNumber(data.endIndex),
    children: (data.children || []).map(convertString)
  };
}