import { Socket } from "node:net";

const connect = Socket.prototype.connect;
const loopbackHosts = new Set(["localhost", "127.0.0.1", "::1", "::ffff:127.0.0.1"]);

Socket.prototype.connect = function (...args) {
  const values = Array.isArray(args[0]) ? args[0] : args;
  const [target, hostOrCallback] = values;
  const host = typeof target === "object" && target !== null
    ? target.host
    : typeof target === "number" && typeof hostOrCallback === "string" ? hostOrCallback : undefined;
  if (host && !loopbackHosts.has(String(host).toLowerCase())) {
    const error = new Error("The AJN test process may only connect to loopback");
    error.code = "AJN_TEST_NETWORK_BLOCKED";
    throw error;
  }
  return Reflect.apply(connect, this, args);
};
