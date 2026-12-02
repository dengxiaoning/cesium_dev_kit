import 'vue'

/**
 * Element Plus 全量安装（src/libs/element.ts）时会把它挂到 globalProperties 上，
 * 老示例页里都在用 `this.$message(...)`，这里补一份声明让 TS 认这个成员。
 */
interface MessageHandler {
  (options: { message: string; type?: 'success' | 'warning' | 'info' | 'error'; [key: string]: unknown }): void
  success(message: string): void
  warning(message: string): void
  info(message: string): void
  error(message: string): void
  closeAll(): void
}

declare module 'vue' {
  interface ComponentCustomProperties {
    $message: MessageHandler
  }
}
