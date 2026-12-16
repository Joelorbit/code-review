#!/usr/bin/env node
import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);

// node_modules/@anthropic-ai/sdk/internal/builtins/node.mjs
import * as buffer from "node:buffer";
import * as child_process from "node:child_process";
import * as crypto from "node:crypto";
import events from "node:events";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as readline from "node:readline";
import * as stream from "node:stream";
import * as util from "node:util";
import * as worker_threads from "node:worker_threads";

export {
  buffer,
  child_process,
  crypto,
  events,
  fs,
  os,
  path,
  readline,
  stream,
  util,
  worker_threads
};
