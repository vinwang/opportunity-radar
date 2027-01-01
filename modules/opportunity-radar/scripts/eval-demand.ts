import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { evaluateDemand, evaluationInputs } from "../backend/demand-evaluation.ts";

const { values } = parseArgs({ options: {
  dataset: { type: "string" }, outputs: { type: "string" }, inputs: { type: "boolean" }, help: { type: "boolean" },
} });
if (values.help) {
  console.log("npm run radar:eval-demand -- [--dataset /path/to/labels.json] [--inputs | --outputs /path/to/votes.json]");
} else {
  if (values.inputs && values.outputs) throw new Error("--inputs 与 --outputs 不同时使用");
  const dataset = JSON.parse(readFileSync(values.dataset ?? new URL("../evaluation/demand-v1.json", import.meta.url), "utf8"));
  const predictions = values.outputs ? JSON.parse(readFileSync(values.outputs, "utf8")) : undefined;
  const implementation = createHash("sha256");
  for (const file of ["judge.ts", "demand.ts", "local-research.ts", "frontier.ts", "demand-evaluation.ts"])
    implementation.update(readFileSync(new URL("../backend/" + file, import.meta.url)));
  const data = values.inputs ? evaluationInputs(dataset) : evaluateDemand(dataset, predictions);
  console.log(JSON.stringify({ implementationHash: implementation.digest("hex"), ...data }, null, 2));
}
