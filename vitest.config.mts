import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['factory/**/*.test.ts'],
    environment: 'node',
  },
})
