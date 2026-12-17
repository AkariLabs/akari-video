import { EventEmitter } from "node:events";
import fs from "node:fs";
import fsPromises from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { Duplex, PassThrough, Writable } from "node:stream";

Object.defineProperty(process, "platform", { value: process.env.TEST_PLATFORM, configurable: true });
Object.defineProperty(process, "arch", { value: "x64", configurable: true });

if (process.env.TEST_CLEANUP_FAILURE === "1") {
  const rm = fsPromises.rm;
  fsPromises.rm = async (target, options) => {
    if (path.basename(target).startsWith("akari-media-bin-")) {
      throw Object.assign(new Error("EPERM: simulated cleanup failure"), { code: "EPERM" });
    }
    return rm(target, options);
  };
}

const mode = process.env.TEST_HTTP;
if (mode === "write-error") {
  fs.createWriteStream = () => new Writable({
    write(_chunk, _encoding, callback) {
      callback(Object.assign(new Error("ENOSPC: simulated write failure"), { code: "ENOSPC" }));
    },
  });
}
syncBuiltinESMExports();

https.get = (_url, _options, callback) => {
  if (mode === "truncated") {
    // Node's HTTP parser receives an incomplete body through an in-memory connection.
    const socket = new Duplex({
      read() {
        this.push("HTTP/1.1 200 OK\r\nContent-Length: 4096\r\nConnection: close\r\n\r\npartial-body");
        this.push(null);
      },
      write(_chunk, _encoding, done) {
        done();
      },
    });
    return http.get({ createConnection: () => socket }, callback);
  }

  const request = new EventEmitter();
  process.nextTick(() => {
    if (mode === "offline") {
      request.emit("error", new Error("offline-postinstall-error"));
      return;
    }

    const response = new PassThrough();
    response.statusCode = 200;
    response.headers = {};
    callback(response);
    response.end("corrupted-bytes");
  });
  return request;
};
