import { spawn } from "node:child_process";

import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const getOneCommit = async(owner: string, repo: string, sha: string) => {
  const result = await execFileAsync(
    "gh",
    ["api", `repos/${owner}/${repo}/commits/${sha}`],
    {
      encoding: "utf-8",
      maxBuffer: 100 * 1024 * 1024,
    }
  );
  return JSON.parse(result.stdout);
};

export const getCommitHistory = async (repoDir: string) => {
  const { stdout } = await execFileAsync(
    "git",
    [
      "-C",
      repoDir,
      "log",
      "--first-parent",
      "HEAD",
      "--format=%H%x1f%P%x1f%an%x1f%aI%x1f%B%x00",
    ],
    {
      encoding: "utf-8",
      maxBuffer: 256 * 1024 * 1024,
    }
  );

  return stdout
    .split("\x00")
    .filter((record) => record.trim())
    .map((record) => {
      const [sha, parents, author, date, ...message] = record
        .trimStart()
        .split("\x1f");

      return {
        sha,
        parents: parents ? parents.split(" ") : [],
        author,
        date,
        message: message.join("\x1f").trim(),
      };
    });
};

export const runPython = (scriptPath: string, args: string[] = []) => {
  return new Promise((resolve, reject) => {
    const python = spawn("python3", [scriptPath, ...args]);

    let stdout = "";
    let stderr = "";

    python.stdout.setEncoding("utf8");
    python.stderr.setEncoding("utf8");

    python.stdout.on("data", (data) => {
      stdout += data;
    });

    python.stderr.on("data", (data) => {
      stderr += data;
    });

    python.on("error", reject);

    python.on("close", (code) => {
      if (code !== 0) {
        return reject(
          new Error(stderr || `Exit code: ${code}`)
        );
      }

      try {
        console.log(stdout.slice(0, 100) + "...");
        resolve(JSON.parse(stdout));
      } catch (error) {
        reject(error);
      }
    });
  });
};