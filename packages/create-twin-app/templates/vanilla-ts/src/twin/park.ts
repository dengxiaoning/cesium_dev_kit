import * as Cesium from 'cesium'
import type { ResModulesType } from 'cesium_dev_kit'

/**
 * 园区示例：全部用代码生成，不依赖任何模型文件。
 *
 * 这样脚手架第一次跑起来就不会因为「模型下载不下来 / CORS / 路径写错」而白屏，
 * 换你自己的数据时，把 buildPark 里的内容替换掉即可。
 */

/** 园区中心。换成你项目所在地的经纬度（WGS84）。 */
export const PARK_CENTER = { lon: 104.0657, lat: 30.657 }

/** 数据源名字。场景文档里 datasource 节点的 name 就是它，改名要同步改这里。 */
export const PARK_DATASOURCE = 'park'

interface BuildingSpec {
  name: string
  /** 相对园区中心的偏移（米），东为 +x，北为 +y */
  offsetX: number
  offsetY: number
  width: number
  depth: number
  height: number
  color: string
}

const BUILDINGS: BuildingSpec[] = [
  { name: 'A 栋 · 研发', offsetX: -140, offsetY: 110, width: 70, depth: 46, height: 62, color: '#3b82f6' },
  { name: 'B 栋 · 研发', offsetX: -40, offsetY: 118, width: 60, depth: 42, height: 48, color: '#3b82f6' },
  { name: 'C 栋 · 生产', offsetX: 96, offsetY: 96, width: 92, depth: 58, height: 34, color: '#0ea5e9' },
  { name: 'D 栋 · 仓储', offsetX: 120, offsetY: -46, width: 84, depth: 62, height: 26, color: '#14b8a6' },
  { name: 'E 栋 · 办公', offsetX: -110, offsetY: -70, width: 66, depth: 44, height: 74, color: '#6366f1' },
  { name: '门卫 / 配电', offsetX: 10, offsetY: -132, width: 26, depth: 18, height: 10, color: '#f59e0b' }
]

/** 米 → 度的粗略换算，园区尺度（几百米）够用 */
function toDegrees(offsetX: number, offsetY: number) {
  const metersPerDegreeLat = 111320
  const metersPerDegreeLon = metersPerDegreeLat * Math.cos((PARK_CENTER.lat * Math.PI) / 180)
  return {
    lon: PARK_CENTER.lon + offsetX / metersPerDegreeLon,
    lat: PARK_CENTER.lat + offsetY / metersPerDegreeLat
  }
}

/**
 * 建园区：地块 + 主路 + 6 栋楼。
 * @param kit createKit 返回的实例
 */
export function buildPark(kit: ResModulesType): Cesium.CustomDataSource {
  const dataSource = new Cesium.CustomDataSource(PARK_DATASOURCE)

  // 地块：抬 1 米，避免和椭球面/影像 z-fighting
  const half = 210
  const corners = [
    toDegrees(-half, -half),
    toDegrees(half, -half),
    toDegrees(half, half),
    toDegrees(-half, half)
  ]
  dataSource.entities.add({
    name: '园区地块',
    polygon: {
      hierarchy: new Cesium.PolygonHierarchy(
        corners.map((corner) => Cesium.Cartesian3.fromDegrees(corner.lon, corner.lat, 1))
      ),
      material: Cesium.Color.fromCssColorString('#1e3a8a').withAlpha(0.28),
      outline: true,
      outlineColor: Cesium.Color.fromCssColorString('#60a5fa').withAlpha(0.65)
    }
  })

  // 主路：从南门到北侧，宽 24 米
  const roadStart = toDegrees(-6, -210)
  const roadEnd = toDegrees(-6, 190)
  dataSource.entities.add({
    name: '园区主路',
    polyline: {
      positions: Cesium.Cartesian3.fromDegreesArrayHeights([
        roadStart.lon,
        roadStart.lat,
        1.5,
        roadEnd.lon,
        roadEnd.lat,
        1.5
      ]),
      width: 24,
      material: Cesium.Color.fromCssColorString('#334155').withAlpha(0.9)
    }
  })

  for (const spec of BUILDINGS) {
    const center = toDegrees(spec.offsetX, spec.offsetY)
    dataSource.entities.add({
      name: spec.name,
      position: Cesium.Cartesian3.fromDegrees(center.lon, center.lat, spec.height / 2),
      box: {
        dimensions: new Cesium.Cartesian3(spec.width, spec.depth, spec.height),
        material: Cesium.Color.fromCssColorString(spec.color).withAlpha(0.92),
        outline: true,
        outlineColor: Cesium.Color.fromCssColorString('#0f172a').withAlpha(0.55)
      }
    })
  }

  kit.viewer.dataSources.add(dataSource)
  return dataSource
}

/** 移除园区（重置用） */
export function removePark(kit: ResModulesType): void {
  const existing = kit.viewer.dataSources.getByName(PARK_DATASOURCE)
  existing.forEach((source) => {
    kit.viewer.dataSources.remove(source, true)
  })
}

/**
 * 把相机放到园区的标准俯视位。
 *
 * 用 flyToBoundingSphere 而不是 flyTo：flyTo 给的 destination 是「相机位置」，
 * 俯角一压，画面中心就跑到园区北边去了，园区会掉到视口下方。
 * 这里换成「框住一个包围球」，由 Cesium 自己算相机该退多远。
 */
export function flyHome(kit: ResModulesType, duration = 2): void {
  const center = Cesium.Cartesian3.fromDegrees(PARK_CENTER.lon, PARK_CENTER.lat, 30)
  const sphere = new Cesium.BoundingSphere(center, 320)
  kit.viewer.camera.flyToBoundingSphere(sphere, {
    offset: new Cesium.HeadingPitchRange(
      Cesium.Math.toRadians(18),
      Cesium.Math.toRadians(-38),
      900
    ),
    duration
  })
}
