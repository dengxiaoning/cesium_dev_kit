/// <reference types="vite/client" />

// vite.config.ts 里通过 define 注入，Cesium 运行时从这里读 Workers / Assets 的地址
declare const CESIUM_BASE_URL: string
