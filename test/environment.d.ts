// Ambient types only; this declaration emits no JavaScript.
declare namespace NodeJS {
  interface ProcessEnv {
    HEYA_TEST_MISSING_KEY?: string;
    HEYA_TEST_DISCORD_TOKEN?: string;
  }
}
