import { describe, expect, it } from "vitest";
import { auth } from "../../lib/auth.js";

interface CapturedAuthConfig {
  user: {
    modelName: string;
    deleteUser?: { enabled?: boolean };
  };
}

describe("account deletion configuration", () => {
  const config = auth as unknown as CapturedAuthConfig;

  it("enables user deletion so the delete-user endpoint is reachable", () => {
    // Better Auth answers POST /delete-user with NOT_FOUND unless this flag is
    // set. App Store review 5.1.1(v) requires an app that creates accounts to
    // let the user delete the account from inside the app, so the flag is part
    // of the product contract, not a preference.
    expect(config.user.deleteUser?.enabled).toBe(true);
  });

  it("keeps the plural user table the rest of the schema uses", () => {
    expect(config.user.modelName).toBe("users");
  });
});
