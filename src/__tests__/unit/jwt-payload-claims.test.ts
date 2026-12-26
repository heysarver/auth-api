import { describe, expect, it } from "vitest";

import { auth } from "../../lib/auth.js";

type DefinePayload = (session: {
  user: Record<string, unknown>;
  session: Record<string, unknown>;
}) => Record<string, unknown>;

type JwtPlugin = {
  id: string;
  options?: { jwt?: { definePayload?: DefinePayload } };
};

function jwtPlugin(): JwtPlugin {
  const instance = auth as unknown as {
    options?: { plugins?: JwtPlugin[] };
    plugins?: JwtPlugin[];
  };
  const plugins = instance.options?.plugins ?? instance.plugins;
  const plugin = plugins?.find((entry) => entry.id === "jwt");
  if (!plugin) throw new Error("jwt plugin is not configured");
  return plugin;
}

describe("bearer JWT payload claims", () => {
  const user = {
    id: "user-123",
    email: "asarver@sarverenterprises.com",
    emailVerified: true,
    name: "Andrew Sarver",
  };
  const session = { id: "session-123", userId: "user-123" };

  it("keeps the session revision in jti", () => {
    const payload = jwtPlugin().options?.jwt?.definePayload?.({
      user,
      session,
    });
    expect(payload?.jti).toBe("session-123");
  });

  it("carries the email and verified flag that core-api reads", () => {
    const payload = jwtPlugin().options?.jwt?.definePayload?.({
      user,
      session,
    });
    expect(payload).toMatchObject({
      email: "asarver@sarverenterprises.com",
      emailVerified: true,
      name: "Andrew Sarver",
    });
  });
});
