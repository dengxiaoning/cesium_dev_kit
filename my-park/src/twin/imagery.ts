import * as Cesium from 'cesium'
import type { CreateKitOptions } from 'cesium_dev_kit'

type ImageryList = NonNullable<CreateKitOptions['MapImageryList']>

/** 底图地址。换成你自己的影像服务时只改这里。 */
const GAODE_TILE =
  'https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}'

/** OpenStreetMap，国内直连不稳定，留作海外部署时的备选（用法见文件末尾注释） */
/**
 * 底图。
 *
 * 注意坐标基准：高德瓦片是 GCJ-02（火星坐标），与 Cesium 用的 WGS84 有几十到几百米偏移。
 * 拿来当「好看的背景」没问题，但不能拿它做量算、定位、模型套合的基准 —— 正式项目请换成
 * 自己的 WGS84 影像服务，或者在地图侧做一次纠偏。
 */
export function createImagery(): ImageryList {
  return [
    {
      type: 'UrlTemplateImageryProvider',
      option: {
        url: GAODE_TILE,
        subdomains: ['1', '2', '3', '4'],
        maximumLevel: 18,
        tilingScheme: new Cesium.WebMercatorTilingScheme()
      }
    }
  ]
}

/**
 * 换 OSM 的写法：把上面 option 整段换成
 *
 *   url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
 *   maximumLevel: 19,
 *   tilingScheme: new Cesium.WebMercatorTilingScheme()
 */
