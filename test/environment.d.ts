// Ambient types only; this declaration emits no JavaScript.
declare namespace NodeJS {
  interface ProcessEnv {
    PAL_TEST_MISSING_KEY?: string;
    PAL_TEST_DISCORD_TOKEN?: string;
  }
}
