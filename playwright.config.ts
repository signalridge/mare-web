import { defineConfig, devices } from "@playwright/test";
import { scaleTimeout } from "./scripts/mare-harness";

const headless = process.env.HEADLESS !== "false";

export default defineConfig({
  testDir: "./e2e",
  outputDir: "./test-results",
  fullyParallel: false,
  workers: 1,
  timeout: scaleTimeout(120_000),
  expect: {
    timeout: scaleTimeout(10_000),
  },
  retries: process.env.CI ? 2 : 0,
  forbidOnly: !!process.env.CI,
  reporter: [
    ["html", { open: "never", outputFolder: "./playwright-report" }],
    ["line"],
  ],
  use: {
    ...devices["Desktop Chrome"],
    headless,
    viewport: { width: 1280, height: 800 },
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    video: process.env.CI ? "on-first-retry" : "retain-on-failure",
  },
  projects: [
    {
      name: "panels",
      testMatch: /panels\.spec\.ts/,
    },
    {
      name: "real-mare",
      testMatch: /(smoke|core|polish|plugins|layout-and-recovery|session-flows|workbench|history)\.spec\.ts/,
    },
  ],
});
