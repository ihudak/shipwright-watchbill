import { defineConfig } from 'vitest/config'

// A test of the web pages asks for jsdom itself: // @vitest-environment jsdom
export default defineConfig({
  test: {
    include: ['test/**/*.test.{ts,tsx}'],
    environment: 'node',
  },
})
