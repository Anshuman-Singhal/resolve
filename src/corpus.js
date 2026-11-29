// corpus.js: load the fixture policy corpus from markdown files.
//
// Format contract (see corpus/*.md):
//   # POL-REFUND: Refund and Returns Policy     document header, with doc id
//   Category line inside the intro: "Category: refund."
//   ## REF-01 Return window                     one passage per section
//
// Each passage keeps its stable id, its document id, its category, its
// title, and its body text, so retrieval results and draft citations can
// point at something a reader can open and verify by eye.

import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_CORPUS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "corpus");

export function loadCorpus(corpusDir = DEFAULT_CORPUS_DIR) {
  const files = readdirSync(corpusDir).filter((f) => f.endsWith(".md")).sort();
  const passages = [];
  for (const file of files) {
    const raw = readFileSync(join(corpusDir, file), "utf8");
    passages.push(...parseDocument(raw, file));
  }
  return passages;
}

export function parseDocument(raw, fileName = "") {
  const lines = String(raw).split(/\r?\n/);
  let docId = null;
  let category = "other";
  const passages = [];
  let current = null;

  const flush = () => {
    if (current) {
      current.text = current.bodyLines.join(" ").replace(/\s+/g, " ").trim();
      delete current.bodyLines;
      passages.push(current);
      current = null;
    }
  };

  for (const line of lines) {
    const docMatch = line.match(/^#\s+(POL-[A-Z]+):\s*(.+)/);
    if (docMatch) {
      docId = docMatch[1];
      continue;
    }
    const catMatch = line.match(/Category:\s*([a-z]+)\./i);
    if (catMatch && !current) {
      category = catMatch[1].toLowerCase();
      continue;
    }
    const secMatch = line.match(/^##\s+([A-Z]+-\d+)\s+(.+)/);
    if (secMatch) {
      flush();
      current = {
        id: secMatch[1],
        docId,
        category,
        title: secMatch[2].trim(),
        file: fileName,
        bodyLines: [],
        text: "",
      };
      continue;
    }
    if (current && line.trim()) current.bodyLines.push(line.trim());
  }
  flush();
  return passages;
}

// Convenience lookup used by the drafter and by tests.
export function passageById(passages, id) {
  return passages.find((p) => p.id === id) || null;
}
