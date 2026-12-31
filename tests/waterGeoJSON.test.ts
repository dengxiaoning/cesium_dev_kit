import { describe, it, expect, vi } from 'vitest'
import { WaterEdit } from '../src/utils/cesiumPluginsExtends/libs/WaterEdit'
import {
  geojsonToWaterSpecs,
  waterBodyToGeoJSONFeature,
  type WaterBody
} from '../src/utils/cesiumPluginsExtends/libs/water/waterCore'

const LNG0 = 117
const LAT0 = 36

/* ------------------------- 纯函数：GeoJSON 导入 / 导出 ------------------------- */

describe('GeoJSON 导入：geojsonToWaterSpecs', () => {
  it('FeatureCollection：Polygon / MultiPolygon → 湖泊，LineString / MultiLineString → 河流，Point 跳过', () => {
    const fc = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { type: 'lake', level: 12.5, params: { opacityMax: 0.7 } },
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [117.0, 36.0],
                [117.01, 36.0],
                [117.01, 36.01],
                [117.0, 36.01],
                [117.0, 36.0]
              ],
              // 内环忽略
              [
                [117.004, 36.004],
                [117.006, 36.004],
                [117.006, 36.006],
                [117.004, 36.004]
              ]
            ]
          }
        },
        {
          type: 'Feature',
          properties: { type: 'pond' },
          geometry: {
            type: 'MultiPolygon',
            coordinates: [
              [
                [
                  [117.02, 36.0],
                  [117.03, 36.0],
                  [117.03, 36.01],
                  [117.02, 36.01]
                ]
              ],
              [
                [
                  [117.04, 36.0],
                  [117.05, 36.0],
                  [117.05, 36.01],
                  [117.04, 36.01]
                ]
              ]
            ]
          }
        },
        {
          type: 'Feature',
          properties: { width: 18, nodeWidths: [10, 40, null] },
          geometry: {
            type: 'LineString',
            coordinates: [
              [117.0, 36.02],
              [117.01, 36.021],
              [117.02, 36.022]
            ]
          }
        },
        {
          type: 'Feature',
          properties: {},
          geometry: {
            type: 'MultiLineString',
            coordinates: [
              [
                [117.03, 36.02, 100],
                [117.04, 36.021, 96]
              ],
              [
                [117.05, 36.02],
                [117.06, 36.021]
              ]
            ]
          }
        },
        {
          type: 'Feature',
          properties: {},
          geometry: { type: 'Point', coordinates: [117.0, 36.0] }
        }
      ]
    }
    const specs = geojsonToWaterSpecs(fc)
    expect(specs).toHaveLength(6)
    // 湖泊：闭合点被去掉，内环忽略，properties.level / params 透传
    expect(specs[0].type).toBe('lake')
    expect(specs[0].area).toHaveLength(4)
    expect(specs[0].level).toBe(12.5)
    expect(specs[0].params).toEqual({ opacityMax: 0.7 })
    // MultiPolygon 拆成两个 pond
    expect(specs[1]).toMatchObject({ type: 'pond' })
    expect(specs[1].area).toHaveLength(4)
    expect(specs[1].level).toBeUndefined()
    expect(specs[2].type).toBe('pond')
    expect(specs[2].area).toHaveLength(4)
    // LineString：默认 river，默认宽度与逐节点宽度、2D 坐标不填 level
    const river = specs[3]
    expect(river.type).toBe('river')
    expect(river.width).toBe(18)
    expect(river.path!.map((n) => n.width)).toEqual([10, 40, undefined])
    expect(river.path!.every((n) => n.level === undefined)).toBe(true)
    // MultiLineString 拆成两条：有 z 的按水面高程，2D 的不填
    expect(specs[4].path!.map((n) => n.level)).toEqual([100, 96])
    expect(specs[5].path!.every((n) => n.level === undefined)).toBe(true)
  })

  it('选项：riverType / lakeType / width / zMode / bankFreeboard 与 properties.type 优先', () => {
    const line = {
      type: 'LineString',
      coordinates: [
        [117.0, 36.0, 50],
        [117.01, 36.0, 48]
      ]
    }
    const ground = geojsonToWaterSpecs(line, { riverType: 'stream', width: 9, zMode: 'ground', bankFreeboard: 1.2 })
    expect(ground[0].type).toBe('stream')
    expect(ground[0].width).toBe(9)
    expect(ground[0].path!.map((n) => n.level)).toEqual([51.2, 49.2])
    // GeoJSON 字符串同样支持；裸几何
    const bare = geojsonToWaterSpecs(JSON.stringify({ type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1]]] }), { lakeType: 'pond' })
    expect(bare[0].type).toBe('pond')
    expect(bare[0].level).toBeUndefined()
    // 3D 面：z 按地面高程 + 余量
    const poly3d = {
      type: 'Polygon',
      coordinates: [[[117, 36, 30], [117.01, 36, 30], [117.01, 36.01, 30]]]
    }
    expect(geojsonToWaterSpecs(poly3d, { zMode: 'ground' })[0].level).toBeCloseTo(30.5, 5)
    expect(geojsonToWaterSpecs(poly3d)[0].level).toBe(30)
  })

  it('GeometryCollection 递归展开；非法输入抛出可读错误', () => {
    const gc = {
      type: 'GeometryCollection',
      geometries: [
        { type: 'LineString', coordinates: [[117, 36], [117.01, 36]] },
        { type: 'Polygon', coordinates: [[[117, 36], [117.01, 36], [117.01, 36.01]]] }
      ]
    }
    expect(geojsonToWaterSpecs(gc).map((s) => s.type)).toEqual(['river', 'lake'])
    expect(() => geojsonToWaterSpecs('not json')).toThrow(/GeoJSON/)
    expect(() => geojsonToWaterSpecs(null)).toThrow(/GeoJSON/)
    expect(() => geojsonToWaterSpecs({ type: 'Polygon', coordinates: [[[117, 36], [117.1, 36]]] })).toThrow(/顶点少于 3 个/)
    expect(() => geojsonToWaterSpecs({ type: 'LineString', coordinates: [[117, 36], ['x', 36]] })).toThrow(/经纬度/)
    expect(() =>
      geojsonToWaterSpecs({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: [[117, 36], [117.1, 36]] },
        properties: { width: -1 }
      })
    ).toThrow(/width/)
    expect(() =>
      geojsonToWaterSpecs({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: [[117, 36], [117.1, 36]] },
        properties: { nodeWidths: [10, 0] }
      })
    ).toThrow(/nodeWidths/)
  })
})

describe('GeoJSON 导出：waterBodyToGeoJSONFeature', () => {
  const river: WaterBody = {
    id: 'w-1',
    type: 'river',
    level: 20,
    width: 16,
    path: [
      { lng: 117, lat: 36, level: 20, width: 10 },
      { lng: 117.01, lat: 36.001, level: 18, width: 40 },
      { lng: 117.02, lat: 36.002, level: 17 }
    ]
  } as WaterBody

  it('河流 → LineString：[lng,lat,level]、properties.width / nodeWidths，与导入互逆', () => {
    const feature = waterBodyToGeoJSONFeature(river)!
    expect(feature.geometry.type).toBe('LineString')
    expect(feature.geometry.coordinates).toEqual([
      [117, 36, 20],
      [117.01, 36.001, 18],
      [117.02, 36.002, 17]
    ])
    expect(feature.properties.width).toBe(16)
    expect(feature.properties.nodeWidths).toEqual([10, 40, null])
    // 往返
    const specs = geojsonToWaterSpecs({ type: 'FeatureCollection', features: [feature] })
    expect(specs).toHaveLength(1)
    expect(specs[0].type).toBe('river')
    expect(specs[0].width).toBe(16)
    expect(specs[0].path!.map((n) => n.level)).toEqual([20, 18, 17])
    expect(specs[0].path!.map((n) => n.width)).toEqual([10, 40, undefined])
  })

  it('多边形湖泊 → 闭合 Polygon，边界即湖岸；往返保留顶点与水位', () => {
    const lake: WaterBody = {
      id: 'w-2',
      type: 'lake',
      level: 15,
      area: [
        { lng: 117, lat: 36 },
        { lng: 117.004, lat: 36 },
        { lng: 117.004, lat: 36.004 },
        { lng: 117, lat: 36.004 }
      ]
    } as WaterBody
    const feature = waterBodyToGeoJSONFeature(lake)!
    expect(feature.geometry.type).toBe('Polygon')
    const ring = feature.geometry.coordinates[0]
    expect(ring).toHaveLength(5)
    expect(ring[0]).toEqual([117, 36, 15])
    expect(ring[4]).toEqual(ring[0])
    const back = geojsonToWaterSpecs(feature)[0]
    expect(back.type).toBe('lake')
    expect(back.level).toBe(15)
    expect(back.area).toEqual(lake.area)
  })

  it('落笔湖泊（无 area）：优先用实际水面外环（MultiPolygon），否则 seed + radius 圆形兜底', () => {
    const pond: WaterBody = { id: 'w-3', type: 'lake', level: 8, seed: { lng: 117, lat: 36 }, radius: 30 } as WaterBody
    const circle = waterBodyToGeoJSONFeature(pond)!
    expect(circle.geometry.type).toBe('Polygon')
    const ring = circle.geometry.coordinates[0]
    expect(ring.length).toBeGreaterThan(8)
    expect(ring[0]).toEqual(ring[ring.length - 1])
    // 顶点在半径 30 m 附近
    const dLng = (ring[0][0] - 117) * 111319.49 * Math.cos((36 * Math.PI) / 180)
    const dLat = (ring[0][1] - 36) * 111319.49
    expect(Math.hypot(dLng, dLat)).toBeCloseTo(30, 0)
    // 实际水面外环：多块 → MultiPolygon
    const polyA = [{ lng: 117, lat: 36 }, { lng: 117.002, lat: 36 }, { lng: 117.002, lat: 36.002 }]
    const polyB = [{ lng: 117.01, lat: 36 }, { lng: 117.012, lat: 36 }, { lng: 117.012, lat: 36.002 }]
    const multi = waterBodyToGeoJSONFeature(pond, { polygons: [polyA, polyB] })!
    expect(multi.geometry.type).toBe('MultiPolygon')
    expect(multi.geometry.coordinates).toHaveLength(2)
  })
})

/* ------------------------- WaterEdit 集成（假 THREE / Cesium） ------------------------- */

class FakeVec3 {
  x = 0
  y = 0
  z = 0
  set(x: number, y: number, z: number) {
    this.x = x
    this.y = y
    this.z = z
    return this
  }
  clone() {
    return new FakeVec3().set(this.x, this.y, this.z)
  }
}
class FakeObj3D {
  name = ''
  visible = true
  renderOrder = 0
  children: any[] = []
  parent: any = null
  position = new FakeVec3()
  add(o: any) {
    if (o.parent) o.parent.remove(o)
    o.parent = this
    this.children.push(o)
  }
  remove(o: any) {
    const i = this.children.indexOf(o)
    if (i >= 0) this.children.splice(i, 1)
    if (o) o.parent = null
  }
}
class FakeGroup extends FakeObj3D {}
class FakeMesh extends FakeObj3D {
  geometry: any
  material: any
  frustumCulled = true
  constructor(geometry: any, material: any) {
    super()
    this.geometry = geometry
    this.material = material
  }
}
class FakeBufferGeometry {
  attributes: Record<string, any> = {}
  index: any = null
  setAttribute(name: string, attr: any) {
    this.attributes[name] = attr
  }
  setIndex(attr: any) {
    this.index = attr
  }
  computeBoundingSphere() {}
  dispose() {}
}
class FakeDataTexture {
  data: any
  width: number
  height: number
  needsUpdate = false
  constructor(data: any, width: number, height: number) {
    this.data = data
    this.width = width
    this.height = height
  }
  dispose() {}
}
class FakeShaderMaterial {
  uniforms: any
  defines: any
  name = ''
  userData: any = {}
  constructor(params: any) {
    Object.assign(this, params)
    this.userData = params.userData || {}
  }
  dispose() {}
}
function createFakeTHREE() {
  return {
    Group: FakeGroup,
    Mesh: FakeMesh,
    BufferAttribute: class {
      array: any
      itemSize: number
      constructor(array: any, itemSize: number) {
        this.array = array
        this.itemSize = itemSize
      }
    },
    BufferGeometry: FakeBufferGeometry,
    DataTexture: FakeDataTexture,
    ShaderMaterial: FakeShaderMaterial,
    Vector3: FakeVec3,
    RedFormat: 1028,
    RGBAFormat: 1023,
    FloatType: 1015,
    UnsignedByteType: 1009,
    LinearFilter: 1006,
    ClampToEdgeWrapping: 1001,
    DoubleSide: 2
  } as any
}
function createFakeScene() {
  const root = new FakeObj3D()
  return {
    root,
    renderer: {
      capabilities: { isWebGL2: true },
      extensions: { has: () => true },
      compile: vi.fn()
    },
    add(o: any) {
      if (root.children.indexOf(o) < 0) {
        o.parent = root
        root.children.push(o)
      }
    },
    remove(o: any) {
      const i = root.children.indexOf(o)
      if (i >= 0) root.children.splice(i, 1)
      o.parent = null
    },
    positionToWorldVector([lng, lat, height]: [number, number, number]) {
      return new FakeVec3().set((lng - LNG0) * 100000, height, (lat - LAT0) * 100000)
    },
    childrenGroup: {
      worldToLocal(v: FakeVec3) {
        return v
      }
    }
  }
}
function makeWater(extra: Record<string, any> = {}, cesium: any = {}, viewer: any = { scene: {} }) {
  const THREE = createFakeTHREE()
  const scene = createFakeScene()
  const waterEdit = new WaterEdit(viewer, cesium, {
    threeJs: { _three: { scene } },
    three: THREE,
    defaultSegments: 32,
    ...extra
  })
  return { waterEdit, scene }
}
/** 假地形服务：高度随经度线性下降，便于断言拾取结果 */
function makeTerrainCesium(heightAt: (lng: number, lat: number) => number) {
  return {
    Cartographic: {
      fromDegrees: (lng: number, lat: number) => ({ lng, lat, height: 0 })
    },
    sampleTerrainMostDetailed: vi.fn(async (_provider: any, positions: any[]) => {
      for (const p of positions) p.height = heightAt(p.lng, p.lat)
      return positions
    })
  }
}

describe('WaterEdit：GeoJSON 导入导出与河流高程拾取', () => {
  it('addWaterFromGeoJSON 按坐标生成多边形湖泊与河流，exportGeoJSON 可往返', async () => {
    const { waterEdit } = makeWater()
    const geojson = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { width: 18, nodeWidths: [10, 36] },
          geometry: {
            type: 'LineString',
            coordinates: [
              [117.0, 36.0, 20],
              [117.002, 36.0004, 18]
            ]
          }
        },
        {
          type: 'Feature',
          properties: { level: 16 },
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [117.0, 36.01],
                [117.004, 36.01],
                [117.004, 36.014],
                [117.0, 36.014],
                [117.0, 36.01]
              ]
            ]
          }
        }
      ]
    }
    const bodies = await waterEdit.addWaterFromGeoJSON(geojson)
    expect(bodies).toHaveLength(2)
    expect(bodies[0].type).toBe('river')
    expect(bodies[0].path!.map((p) => p.width)).toEqual([10, 36])
    expect(bodies[0].path!.map((p) => p.level)).toEqual([20, 18])
    expect(bodies[1].type).toBe('lake')
    expect(bodies[1].area).toHaveLength(4)
    expect(bodies[1].level).toBe(16)

    const exported = waterEdit.exportGeoJSON()
    expect(exported.type).toBe('FeatureCollection')
    expect(exported.features).toHaveLength(2)
    expect(exported.features[0].geometry.type).toBe('LineString')
    expect(exported.features[1].geometry.type).toBe('Polygon')
    // 再导回：数量、类型、几何一致
    const again = await waterEdit.addWaterFromGeoJSON(exported)
    expect(again).toHaveLength(2)
    expect(again[0].path!.map((p) => p.level)).toEqual([20, 18])
    expect(again[0].path!.map((p) => p.width)).toEqual([10, 36])
    expect(again[1].area).toEqual(bodies[1].area)
    expect(again[1].level).toBe(16)
    // 限定 scope 导出
    const firstScope = waterEdit.listScopes()[0].id
    expect(waterEdit.exportGeoJSON({ scopeIds: [firstScope] }).features).toHaveLength(2)
    waterEdit.dispose()
  })

  it('2D GeoJSON 河道：按经纬度逐点拾取地形高程（+ 岸顶余量）作为水位，不被地形遮挡', async () => {
    const cesium = makeTerrainCesium((lng) => 100 - (lng - 117) * 2000)
    const { waterEdit } = makeWater({}, cesium, { scene: {}, terrainProvider: {} })
    const bodies = await waterEdit.addWaterFromGeoJSON({
      type: 'LineString',
      coordinates: [
        [117.0, 36.02],
        [117.001, 36.02],
        [117.002, 36.02]
      ]
    }, { width: 12 })
    expect(bodies).toHaveLength(1)
    const body = bodies[0]
    // 期望高程：100, 98, 96 + 0.5（拾取用纯地形服务，不经格网粗化）
    const levels = body.path!.map((p) => p.level as number)
    expect(levels[0]).toBeCloseTo(100.5, 4)
    expect(levels[1]).toBeCloseTo(98.5, 4)
    expect(levels[2]).toBeCloseTo(96.5, 4)
    expect(body.path!.every((p) => (p.level as number) > 10)).toBe(true)
    waterEdit.dispose()
  })

  it('2D GeoJSON 河道倒坡：拾取高程后按水流方向压平为非递增水位', async () => {
    const cesium = makeTerrainCesium((lng) => 100 + (lng - 117) * 2000)
    const { waterEdit } = makeWater({}, cesium, { scene: {}, terrainProvider: {} })
    const bodies = await waterEdit.addWaterFromGeoJSON({
      type: 'LineString',
      coordinates: [
        [117.0, 36.02],
        [117.001, 36.02],
        [117.002, 36.02]
      ]
    }, { width: 12 })
    const levels = bodies[0].path!.map((p) => p.level)
    expect(levels[0]).toBeCloseTo(100.5, 5)
    expect(levels[1]).toBeCloseTo(100.5, 5)
    expect(levels[2]).toBeCloseTo(100.5, 5)
    waterEdit.dispose()
  })

  it('sampleGroundElevation：按经纬度拾取地形高程；无地形返回 null', async () => {
    const cesium = makeTerrainCesium(() => 88)
    const { waterEdit } = makeWater({}, cesium, { scene: {}, terrainProvider: {} })
    expect(await waterEdit.sampleGroundElevation(117.0, 36.0)).toBe(88)
    const plain = makeWater()
    expect(await plain.waterEdit.sampleGroundElevation(117.0, 36.0)).toBeNull()
    waterEdit.dispose()
    plain.waterEdit.dispose()
  })

  it('手绘 finishDraftPath 保留落点时拾取的高程（不再回退到 0 高程格网）', async () => {
    const { waterEdit } = makeWater()
    waterEdit.setTool({ mode: 'drawPath', type: 'river', width: 20 })
    ;(waterEdit as any)._draftPath = [
      { lng: 117.0, lat: 36.0, level: 90.5, height: 90, width: 8 },
      { lng: 117.001, lat: 36.0004, level: 92.5, height: 92, width: 36 },
      { lng: 117.002, lat: 36.001, level: 88.5, height: 88, width: 12 }
    ]
    const body = await waterEdit.finishDraftPath()
    expect(body).toBeTruthy()
    // 90.5 → 92.5 倒坡压平为 90.5 → 88.5；不是格网的 0.5
    expect(body!.path!.map((p) => p.level)).toEqual([90.5, 90.5, 88.5])
    expect(body!.path!.map((p) => p.width)).toEqual([8, 36, 12])
    waterEdit.dispose()
  })

  it('导入失败原子回滚：第二个水体非法时移除已创建的第一个水体与自动新建 scope', async () => {
    const { waterEdit } = makeWater()
    const before = waterEdit.listScopes().length
    const bad = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { level: 10 },
          geometry: {
            type: 'Polygon',
            coordinates: [[[117.0, 36.0], [117.004, 36.0], [117.004, 36.004], [117.0, 36.004]]]
          }
        },
        {
          type: 'Feature',
          properties: { width: 10 },
          geometry: {
            type: 'LineString',
            coordinates: [
              [117.0, 36.01, 10],
              [117.001, 36.01, 15]
            ]
          }
        }
      ]
    }
    await expect(waterEdit.addWaterFromGeoJSON(bad)).rejects.toThrow()
    expect(waterEdit.listWaters()).toHaveLength(0)
    expect(waterEdit.listScopes().length).toBe(before)
    waterEdit.dispose()
  })

  it('空 GeoJSON / 仅 Point：给出明确错误', async () => {
    const { waterEdit } = makeWater()
    await expect(waterEdit.addWaterFromGeoJSON({ type: 'FeatureCollection', features: [] })).rejects.toThrow(/没有可导入/)
    await expect(
      waterEdit.addWaterFromGeoJSON({ type: 'Point', coordinates: [117, 36] })
    ).rejects.toThrow(/没有可导入/)
    waterEdit.dispose()
  })
})
