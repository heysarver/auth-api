/**
 * SAR-1710. Staging shares the production SendGrid account, so a throwaway
 * sign-up probe there lands a hard bounce against the sending domain and costs
 * sender reputation that production pays for. These tests pin the guard that
 * keeps a non-production environment from delivering to a real inbox.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { mockSendGridSend } from "../setup.js";

const mockSmtpSendMail = vi.hoisted(() => vi.fn());
const mockCreateTransport = vi.hoisted(() =>
  vi.fn(() => ({
    sendMail: mockSmtpSendMail,
  }))
);

vi.mock("nodemailer", () => ({
  default: {
    createTransport: mockCreateTransport,
  },
}));

describe("sendEmail environment guard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    delete process.env.SMTP_HOST;
    delete process.env.SMTP_PORT;
    delete process.env.SMTP_FROM;
    delete process.env.EMAIL_SINK_ADDRESS;
    delete process.env.APP_ENVIRONMENT;
    process.env.SENDGRID_API_KEY = "test-api-key";
    process.env.SENDGRID_FROM_EMAIL = "noreply@morningshepherd.com";
    process.env.SENDGRID_FROM_NAME = "Morning Shepherd";
    process.env.SUPPORT_EMAIL = "support@morningshepherd.com";
    mockSendGridSend.mockResolvedValue([{ statusCode: 202 }]);
  });

  it("redirects a staging message to the sink instead of the recipient", async () => {
    process.env.APP_ENVIRONMENT = "staging";

    const { sendEmail } = await import("../../lib/email.js");
    await sendEmail({
      to: "iris.su1113.su.proper@gmail.com",
      subject: "Verify your email",
      text: "verify",
      html: "<p>verify</p>",
    });

    expect(mockSendGridSend).toHaveBeenCalledTimes(1);
    const message = mockSendGridSend.mock.calls[0][0];
    expect(message.to).toBe("support@morningshepherd.com");
    expect(message.subject).toBe(
      "[staging -> iris.su1113.su.proper@gmail.com] Verify your email"
    );
  });

  it("honours EMAIL_SINK_ADDRESS when the deployment sets one", async () => {
    process.env.APP_ENVIRONMENT = "staging";
    process.env.EMAIL_SINK_ADDRESS = "sink@morningshepherd.test";

    const { sendEmail } = await import("../../lib/email.js");
    await sendEmail({
      to: "probe@example.test",
      subject: "Verify your email",
      text: "verify",
    });

    const message = mockSendGridSend.mock.calls[0][0];
    expect(message.to).toBe("sink@morningshepherd.test");
  });

  it("delivers to the real recipient in production", async () => {
    process.env.APP_ENVIRONMENT = "production";

    const { sendEmail } = await import("../../lib/email.js");
    await sendEmail({
      to: "andrew@morningshepherd.com",
      subject: "Verify your email",
      text: "verify",
    });

    const message = mockSendGridSend.mock.calls[0][0];
    expect(message.to).toBe("andrew@morningshepherd.com");
    expect(message.subject).toBe("Verify your email");
  });

  it("keeps the old behavior when APP_ENVIRONMENT is unset", async () => {
    const { sendEmail } = await import("../../lib/email.js");
    await sendEmail({
      to: "local@example.test",
      subject: "Verify your email",
      text: "verify",
    });

    const message = mockSendGridSend.mock.calls[0][0];
    expect(message.to).toBe("local@example.test");
    expect(message.subject).toBe("Verify your email");
  });

  it("redirects the SMTP path too", async () => {
    process.env.APP_ENVIRONMENT = "staging";
    process.env.SMTP_HOST = "127.0.0.1";
    process.env.SMTP_PORT = "1025";

    const { sendEmail } = await import("../../lib/email.js");
    await sendEmail({
      to: "probe@gmail.com",
      subject: "Verify your email",
      text: "verify",
    });

    expect(mockSendGridSend).not.toHaveBeenCalled();
    const sent = mockSmtpSendMail.mock.calls[0][0];
    expect(sent.to).toBe("support@morningshepherd.com");
    expect(sent.subject).toBe("[staging -> probe@gmail.com] Verify your email");
  });
});
