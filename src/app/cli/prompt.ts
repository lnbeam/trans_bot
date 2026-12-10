import { createInterface } from "readline";
import { Writable } from "stream";

/** Asks a question in the terminal; `secret` hides what is typed */
export const ask = (
  question: string,
  options: { secret?: boolean; signal?: AbortSignal } = {},
): Promise<string> =>
  new Promise((resolve, reject) => {
    let muted = false;
    const output = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        if (!muted) process.stdout.write(chunk);
        callback();
      },
    });
    const rl = createInterface({
      input: process.stdin,
      output,
      terminal: process.stdin.isTTY,
    });
    const onAbort = () => {
      rl.close();
      reject(new Error("aborted"));
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });
    rl.question(question, (answer) => {
      options.signal?.removeEventListener("abort", onAbort);
      rl.close();
      if (options.secret) process.stdout.write("\n");
      resolve(answer.trim());
    });
    muted = Boolean(options.secret);
  });

export const confirm = async (question: string): Promise<boolean> => {
  const answer = await ask(`${question} [y/N] `);
  return /^(y|yes|т|так|д|да)$/i.test(answer);
};
