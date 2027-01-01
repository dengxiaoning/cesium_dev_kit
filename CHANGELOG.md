# Changelog

本项目遵循 [语义化版本](https://semver.org/lang/zh-CN/) 规范。

`1.2.1` 及之前的条目为手工维护；`1.3.0` 起由 [changesets](https://github.com/changesets/changesets)
在发版时生成 —— 尚未发版的改动记录在 `.changeset/` 目录，而不是写在这里。
版本号怎么判定、多久发一次，见 [RELEASING.md](RELEASING.md)。

## 1.19.0 - 2027-01-01

### 新增 / 变更（Added / Changed）

- TerrainEdit 地表贴图烘焙策略可配 + 持久化缓存（#120）
  
  - 新增 `textureBake` 模块选项与 `setTextureBakeOptions()`：可改快档 / 升清档的 `maxSize` / `maxTiles` / `metersPerPixel` / `timeoutMs` / `concurrency` / `retries`；`quick: null` 单段式一次烘到位，`upgrade: null` 关掉后台升清
  - 修复缓存命中后仍无条件调用 `_upgradeTexture()` 重复发瓦片请求的问题：已是最终档的缓存命中直接套用，不再升清
  - 烘焙缓存改为按「经纬度范围 + 影像图层签名」复用（跨区域 / 撤销重做 / 套模板 / 恢复格网），`clear()` 后同范围恢复也能命中
  - 新增 `textureBake.cache` 持久化钩子与 `createIndexedDBTextureCache()` 内置 IndexedDB 实现（从 `cesium_dev_kit/terrain` 导出）
  - 新增 `applyCachedTexture()`（直接套用缓存画布 / 持久化图片并取消在途请求）与 `cancelTextureBake()`
  - `importData()` 高度场分段上限从 256 对齐到 1024（与 `importHeightField()` 一致）

### 修复（Fixed）

- TerrainEdit 笔刷与掩膜修复：整平抹平、平滑拖拽卡顿
  
  - 整平笔刷自动目标改回「落笔点附近主地面高程」作为整笔唯一的水平目标面，削高填低，拖过起伏 / 台阶地面时不再沿路径保留原地形坑洼
  - 平滑笔刷忽略低于掩膜识别阈值（0.05m）的边缘微小写入，避免编辑区外缘长出零散碎格和毛刺洞环
  - 重写 `buildEditMask` 增量路径：只重算有效覆盖状态变化的格子及其渐隐带，距离场封顶并只在编辑包围盒内做孔洞洪泛，轮廓追踪改用整数格边键与行缓存采样
  - 修复增量掩膜把顶点脏矩形当格范围传入导致字段错位、拖拽期掩膜停在上一笔的问题；`_refreshEditRegion` 改为只把本拍新增的改动矩形交给掩膜
  - 外沿掩膜扩散只扫描当前掩膜范围；示例页涂抹过程中跳过每 700ms 的整场统计扫描

## 1.18.0 - 2026-12-31

### 新增 / 变更（Added / Changed）

- 水域编辑支持 GeoJSON 双向互通与河流高程拾取：
  
  - 新增 `waterEdit.addWaterFromGeoJSON(geojson, options)` 与 `terrainWater.addWaterFromGeoJSON`：支持 `FeatureCollection` / `Feature` / 裸几何 / `GeometryCollection` 与 JSON 字符串，`Polygon` / `MultiPolygon` → 多边形湖泊，`LineString` / `MultiLineString` → 河流 / 溪流；`properties.type`、`width`、`nodeWidths`、`level`、`params` 透传；导入原子回滚。
  - 新增 `waterEdit.exportGeoJSON()` 与 `terrainWater.exportGeoJSON`：河流导出 `LineString`（`[lng, lat, level]` + `nodeWidths`），多边形湖导出闭合 `Polygon`，落笔湖按地形与水位提取实际水面轮廓（取不到退回圆形）。
  - 新增纯函数 `geojsonToWaterSpecs` / `waterBodyToGeoJSONFeature`（从 `water-edit` 与 `terrain` 子路径导出）。
  - 河流高程拾取：手绘 `finishDraftPath` 保留落点时拾取的地表高程（+ 岸顶余量）作为水位并按沿程非递增压平；2D GeoJSON 河道逐点调用新增的 `sampleWaterTerrainHeights` / `waterEdit.sampleGroundElevation(lng, lat)` 采样地形高程，带地形或地形编辑区域不再被地形遮挡。
  - 水域示例页新增「导入 GeoJSON / 导出 GeoJSON」按钮；`guides/water.zh.md` / `water.en.md` 成对补充说明。
- 水域编辑：新增可变宽河流与多边形湖泊绘制。
  
  - 河流/溪流节点可带本地宽度 `width`（`WaterPathNode.width`），沿中心线线性插值，渲染、统计、`sampleWaterAmount` 判定与包围盒都按本地宽度计算；快照路径节点支持 `[lng, lat, level, width]` 4 元组。
  - 静态水体传 `area` 时生成多边形湖区统一水体几何（水平顶面 + 贴地渐隐裙边，带真实厚度、底部略嵌入地形；同一几何 / mesh / 材质），`setWaterArea` 修改后立即按新轮廓渲染。
  - 新增 `autoBoundary` 配置（`WaterEditOptions` 默认值 / `addWater` 与 GeoJSON 导入单次覆盖 / `setAutoBoundary()` 运行时修改 / 快照保留）：默认 `true` 沿用户手绘直边等距插值加密（保留直边与拐角、不做径向放大），再沿外法线向外探测当前水位等高线，让水面边缘顺着周边山体 / 坑堤轮廓收成自然弧线（探测范围随绘制范围自适应，探测点不参与自动水位计算）；`false` 严格按用户绘制顶点制作水域。
  - `setTool` 新增 `drawPolygon` 手绘多边形湖泊工具；新增 `finishDraftPolygon` / `cancelDraftPolygon` / `undoDraftPolygonNode` / `getDraftPolygon`。
  - `drawPath` 手绘河流时每个落点记录当时的工具宽度，拖动宽度后再落点即可画出宽窄不一的河道。
  - 修复：已有小河流 scope 放不下新画的更大湖面时，把湖面错误挂到旧 scope 被裁切而“绘制后不见了”；现在按完整湖岸轮廓匹配 scope，放不下自动新建，并为 scope 预留编辑余量。
  - 新增完成态控制点编辑 `selectWater` / `clearWaterSelection` / `getSelectedWater` / `setHandlesVisible`：河流显示中心线节点控制点、多边形湖泊显示湖岸顶点控制点，拖拽实时更新几何并按地形重算河流水位（`/tools/water` 示例页绘制完成后自动选中并显示可拖拽控制点）。
  - 绘制态 / 完成态编辑右键结束：右键完成绘制或调整控制点后自动退出绘制工具、取消选中并收起控制点，点击水体列表项可重新进入编辑；新增 `select` 变更事件。
  - 河流 ribbon 贴地：节点水位接近地面时按每个顶点采样高度格网地面并抬 0.5 m 贴合坡面 / 沟谷，避免控制点之间线性插值导致河道悬空；显式高出地面的河道（如抬高水位）仍保留原水位。
  - 多边形湖泊贴合坑堤且无缺口黑边：新增 `refineWaterPolygon` 对用户手绘边界做边级线性插值加密（保留直边与拐角、不切角磨圆、不向外扩半径），`autoBoundary=false` 时关闭；自动水位对实际生效湖岸取地表高程的 75% 分位（排除单个最高离群点）+ 0.25m，兼顾蓄水面高度与四周贴边；重写 `triangulatePolygon` 先剔除重采样共线中间点并带容差耳切，修复凹多边形缺口；顶面保持水平水面，湖岸裙边向下贴到当地地形（底部嵌入 0.35m，水色透明渐隐、无深色湿岸缘/亮边），顶面与裙边在同一份几何内组成一个整体，不是悬空薄片、不是垂直立方体壁、也不是分开的上下两层；调水位时重建几何保证裙边持续贴地。

## 1.17.1 - 2026-12-30

### 修复（Fixed）

- Road：修复控制点拖拽异常中断后相机输入残留锁定（新增 blur / pointercancel / visibilitychange / Esc 与 watchdog 兜底，并公开 `releaseCameraLock()` / `abortDrag()`）；混合贴地拖拽按坐标缓存模型 / 地形采样，只重采受影响段，并提供 `mixed.dragPreview` 拖拽预览降采样与松手全质量重建；混合拾取缝隙探针只使用地形高程，避免高架模型平台把合法地形误判成缝隙底，新增 `mixed.gapFloorPick` 开关；`beginInsertPoint(id)` 改为返回 `boolean`，道路缺失 / 被融合锁定时返回 `false` 且不注册监听（#119）。
- Road：混合贴地（mixed）自动采样加入可通行过滤，门楼屋顶、栏杆、树冠这类窄且高出地面的模型表面不再被当成路面爬升——新增 `maxModelHeightDiff`、`platformCheck`、`minPlatformRun`、`maxPlatformSlope` 与 `acceptModelSample` 回调配置，中心线与边线采样共用同一套过滤（#118）。
- TerrainEdit：修复粗基准异步重采完成时把整块编辑区域覆盖回原始地形的问题（重采改在副本上进行，期间可正常涂抹；若已经有编辑掩膜 / 撤销历史，或采样期间用户已经编辑 / 正在拖动 / 撤销，则丢弃本次重采结果，不再出现「平滑等任意一笔后整区突然变回未编辑地面」）。
- TerrainEdit：修复环形 / 回旋笔触留下的黑色穿孔（编辑掩膜对笔迹围住的内部孔洞做填充，裁剪只保留完整外轮廓）、编辑区外与边界容差处误画红圈（范围外收起笔刷光标、拾取交点限制在格网范围内）、以及陡壁处笔刷圈被逐点高度拉成竖线 / 漂移（所有模式统一画成过落点的水平圆盘）。
- TerrainEdit：多区域材质与手绘区域按 `regionId` 隔离，非活动区域的只读视图同步渲染各自的底部 / 边坑材质与手绘；材质 API 新增可选 `regionId` 参数；`exportAll()` / `importData()`（v2）持久化每块区域的材质与手绘并兼容 v1 旧快照；异步材质加载加入代次令牌，切区 / 删区 / 清空后迟到结果不再串区；切区不再把上一块的贴图 / 手绘 / 遮罩带过去（#117）。
- TerrainEdit：地形高度采样增加总时限（8s），`sampleTerrainMostDetailed` / `sampleTerrain` 长时间不返回时退到渲染高度兜底并让 `setArea` 正常完成，再由后台重采补准；示例页进入时先把镜头对准默认编辑区，不再等地形加载和 600 段采样结束后才定位。

## 1.17.0 - 2026-12-27

### 新增 / 变更（Added / Changed）

- 新增 `cesium_dev_kit/road` 按需引入子路径（`Road`、`createRoadAdapter` 与道路纯函数），README 中英文、`typedoc` 入口与 package exports 同步接入。
  
  所有 API 类页顶部新增可直接复制的「按需引入 + 整体引入」调用示例（由 `scripts/class-usage.mjs` 统一维护），并修正 `Graphics` 单模块示例；文档首页补充「子路径与类对照」表与无独立子路径类的说明。
- 新增 `cesium_dev_kit/terrain-edit` 独立子路径，`TerrainEdit` 支持按需引入：单模块入口自动创建 `viewer + ThreeJs + TerrainEdit`，返回 `{ viewer, terrainEdit, threeJs, dispose }`（先 `threeJs.initThree({ center })` 再绘制），销毁时按 `terrainEdit → threeJs → viewer` 逆序释放，构造失败自动回滚；同时兼容已有 viewer / ThreeJs 的构造调用。
  
  同步更新 `TerrainEdit` 报错提示（不再只提示 createKit）、README 中英文、typedoc 入口与子路径对照表；地形编辑示例页 `src/views/example/terrain/terrainEdit.vue` 改为通过 `singleImport/TerrainEdit` 按需引入验证。

### 修复（Fixed）

- 修复 Cesium 1.105 / latest 类型声明兼容问题：`TerrainEdit` 中对 `Globe.clippingPolygons` 的访问改为兼容类型断言，`Base` 中对可选的 `scene.sun` / `scene.moon` / `scene.skyAtmosphere` 判空，`npm run typecheck` 在兼容矩阵下通过。
- 修复文档漂移并补齐水域可发现性：同步 README 中英文与 typedoc 入口的子路径数量 / 清单 / 类表 / 示例数，新增中英文水域编辑指南与 README 水域章节、演示截图，并新增 `scripts/check-docs-facts.mjs`（`npm run docs:facts`）作为快照文档事实的 CI 门禁。

## 1.16.5 - 2026-12-26

### 修复（Fixed）

- 修复道路控制点与切线手柄在编辑地形台阶 / 立面缝隙处「飘在路面上方或坡脚」的问题：手柄（含切线端点、方向箭头）改为对齐实际渲染中心线的最终高程，与路面修复后的高程保持一致。

## 1.16.4 - 2026-12-26

### 修复（Fixed）

- 道路贴模型 / 混合贴地 / 编辑地形：地形与模型、模型与模型相交处留下的立面缝隙，缝底低点不再被当作道路高程或落点——中心线与左右边线采样同时用多半径探针、沿线 V 形剖面和沿窄缝延伸识别缝底，并按两侧坡顶桥接（较宽缝隙、8 m 站距下约 1 m 的浅下陷也能修复），避免路面在缝隙处折成 90° 或明显下陷；近垂直立面命中只在独立模型（未与其它模型 / 地形相交）时保留，相交模型的立面命中在拾取 / 采样时跳过；混合贴地存在逐点来源指定时只用沿线剖面判定，避免把合法贴地低段误抬高。
- 地形编辑 / 道路绘制相机操作修复：`TerrainEdit.enableBrush` 与地形示例的盒子拖拽模式配置 `rotateEventTypes` / `tiltEventTypes` 时误用了 `ScreenSpaceEventType.RIGHT_DOWN` / `MIDDLE_DOWN`（相机角标只认 `CameraEventType.RIGHT_DRAG` / `MIDDLE_DRAG`，前者取值 5 / 10 无效），导致右键无法拖动视角、看起来像右键被锁住；现改为正确的 `CameraEventType` 并原样保存 / 恢复进入笔刷前的相机配置。`road-terrain` 示例统一为左键、右键拖动均可转视角（地形笔刷开启时左键让给涂抹，只保留右键转视角）、中键倾斜、滚轮缩放，地形笔刷与道路绘制 / 完成后保持一致；`Road` 拖动控制点时锁定底图相机输入（只能拖动道路，松手原样恢复），`startDraw` / `_endDraw` 同时清理残留手柄并释放相机输入锁，避免绘制结束后无法拖动地图。

## 1.16.3 - 2026-12-25

### 修复（Fixed）

- 修复道路与多区域编辑地形贴合相关的一系列问题：
  
  - V 型交叉融合缝隙：`clipBranchBandToHost` 增加导流带圆角并只向主干走廊内收，避免锐角岔口露出宽楔形草地。
  - 编辑地形取高与观察贴合：`TerrainEdit.sampleHeight` 支持 `surface: 'mesh'`（与渲染网格同对角线并扣减下沉/缝合量），新增 `maskVisibilityAt` 区分可见编辑区与包围盒内透明区域；可见区渐隐混合取 `max(渲染地形, 编辑高度)`，并统一掩膜 alpha 阈值。
  - 道路贴地守卫：新增 `roadTerrainGuard`，逐三角面采样地表、按三角面内最大高差抬升路面；扣除 RoadThree 的 `ROAD_SURFACE_LIFT` 渲染抬升，按站横向取齐并沿纵向膨胀+加权平滑抬升量，同时平滑左右边线横坡抖动，避免路面被地形压住以及坡道上出现肿块、一段宽一段窄。
  - 示例页与渲染：道路带支持左/中/右三列三角化，混合贴地及编辑区边界高程缓存随地形更新正确失效；示例页保留 `surfaceLift = 0.35` 的离地净空并通过 `RoadHeightProvider.lift` 传入道路，贴地守卫将其计入 `renderLift`（与 `ROAD_SURFACE_LIFT` 合计 0.65m）后再计算补抬量，既避免缓坡与编辑区边界穿模，也不会重复补抬鼓包。
  - 编辑区路带横坡与混合贴地模型边界：编辑区边线横坡限幅保持 ±3m 横坡 / 6m 高差，避免路带沿格网斜边大幅侧倾显得宽厚；混合贴地「模型 ↔ 地形」来源切换段按 2m 细分、整条横断面统一按中心点判来源，模型边沿处全宽切换且条带保持满宽，不再在模型边上收窄或折断。
  - 补充/更新 `junctionClip`、`road`、`roadThree`、`terrainSampleHeight`、`terrainVisibleFit` 及新增 `roadTerrainGuard` 单元测试。

## 1.16.2 - 2026-12-25

### 修复（Fixed）

- 修复贴模型道路（`clamp: 'model'` / `'mixed'`）的高程采样：
  
  - 场景里有 glTF 模型或 3D Tiles 时，只用与视角无关的 CPU 射线求交采样模型 / 瓦片表面，
    不再用 Cesium 屏幕深度 `scene.sampleHeight` 兜底——那个值按屏幕深度取值，镜头一转
    就可能把地面点采成模型顶面高，整条路跟着偏离模型。
  - 场景里既没有 glTF 模型也没有 3D Tiles 时（CPU 求交无从下手），保留旧行为：先
    `scene.sampleHeight`，再 `scene.getHeight(carto, CLAMP_TO_3D_TILE)`，两者都要通过值域校验
    （与地表高差不超过 2km）才认。
- 修复道路绘制时「取点失败还会漂」：`setSurfacePicker` 设置后以拾取器为准，返回 `null` 即本次取点失败。
  
  - 拾取器返回 `null` 或抛错，表示光标下取不到可见地表（编辑区外且瓦片未加载 / 天空 / 地平线外）：
    这一次取点直接按失败处理（绘制不落点、拖拽不动），不再退回 `scene.pickPosition`
    （会读到深度缓冲伪值）或椭球求交（`h = 0` 的假点，比真实地表低一千多米，落点沿视线飘到几百米外）。
  - 需要兜底请在拾取器内部自己写（`terrainEdit.pickSurface` 自带的 `globe.pick` 兜底保持不变）。
  - `guides/road.zh.md` / `guides/road.en.md` 补充了这条语义说明，`tests/road.test.ts` 增加对应用例。
- 修复 `fusion: 'single-context'` + `depth: 'canvas-blit'` 下 three 内容永远盖在 Cesium 模型 / 地形上
  （贴地物看起来「印」在模型表面，旋转视角时贴着模型滑动）：深度共享此前并未真正生效。
  
  - 深度来源改为 `view.globeDepth.framebuffer`——Cesium 不透明物（地球 / 3D Tiles / 模型 / 实体）
    真正写入深度的 FBO（picking 期间不用它）；之前优先取 `sceneFramebuffer`，那张 FBO 的深度恒为
    清屏值 1，blit 过来等于没有深度。仅在没有 globeDepth 且开启后处理时才退回它。
  - 对齐两边的对数深度刻度：Cesium 用按可见内容每帧收紧的「工作视锥」near/far，three 用相机视锥
    （0.1 / 1e10），同一个世界点算出的深度值差几倍，three 永远更近。现在挂 postRender 时会包装
    `uniformState.updateFrustum`，把工作视锥的 near/far 临时换成相机视锥再同步 uniform（用完即还原；
    2D 模式、关闭对数深度时跳过），`_disableDepth()` / `dispose()` 时恢复原生实现。
  - `getFusionStatus()` 新增 `logDepthAligned`，用于确认刻度是否已对齐。
  - 想让 three 内容保持「永远画在最上层」的旧表现，传 `depth: 'none'` 即可。
  - `guides/cesium-three-fusion.zh.md` / `.en.md` 更新了深度来源、刻度对齐与排查说明，
    新增 `tests/threeDepthShare.test.ts`。

## 1.16.1 - 2026-12-25

### 修复（Fixed）

- - 1：新增 `libs/road/junctionClip.ts` 纯函数（`pointInCorridor` / `intersectPolylinePair` / `clipBranchBandToHost`），`road/types.ts` 增加渲染期类型 `RoadBandClipInput / RoadBandClipResult`（不写入 `RoadState`）；新增 `tests/junctionClip.test.ts` 9 个用例。
  - 2：`Road.ts` 增加 `_renderBands` / `_junctionHostBands` / `_junctionRendering`、`_junctionContextFor` / `_rerenderJunctionBranches` / `_stageJunctionBand`；`_bandEdges` 始终保留未裁切原边线（车辆高程不受影响）；主干渲染完成后自动重渲染挂接支路；`merge / unmerge / remove / clear / applyState / _cleanupFusionReferences` 统一清理裁切缓存；陈旧 `mergeRef` 自动退化为普通渲染。
  - 3：three 后端支路按主干外侧路缘裁切并封口（封口顶点高程取主干路缘插值）；`RoadThreeSurface.layerPriority` 主干 `1` / 支路 `-1` / 普通缺省 `0`，`renderOrder` 支路 100、普通 300（不变）、主干 320，`uLayerBias` 支路 0.05m 兜底；`signature` 纳入 `layerPriority`。
  - 4：Cesium 后端参与融合的道路统一走裁切后的 `polygon + perPositionHeight`（与 three 同几何同接缝高程）；非融合道路保持原 `corridor` / `_renderSurfaceRoad` 逻辑。
  
  
  - 修复道路模块若干渲染问题：
  
  - 道路融合岔路口（含 V 型锐角接入）支路按主干外侧路缘裁切并沿路缘封口，解决贴图错位、路口黑斑与楔形缝隙；主干连续完整，标线在路口边缘收口。
  - 编辑地形上的道路按 2 m 细分并在覆盖区内逐点取真实高程（含左右边线），解决地形从路面中穿出、路缘锯齿的问题；未声明 `coversRegion` 的普通高程 provider 行为不变。
  - 编辑地形 + 混合贴地场景下绘制完成时的卡顿优化：地面来源的细分点与边线点不再逐点触发模型拾取。
  - 调整道路取点标记与绘制完成后控制点的显示尺寸，近景/远景下大小更稳定。
  
  - 修复（`Road.ts`）：
    - 新增 `_isExactHeightRegion / _sampleBandEdgeHeight`：当 `heightProvider.coversRegion(lng, lat)` 为真时，左右边线逐点取真实地表高程（仍按 maxTilt / maxRise 限幅），不再只靠探针外推；
    - 新增 `_densifyEditedBand / _buildRenderBand`：编辑区内的渲染带按 `ROAD_EDITED_RENDER_STEP_METERS = 2` m 细分中心线并逐点取高，边线逐点取高；非覆盖区按原 8 m 边线插值回退；顶点上限 12000 防失控；`_bandEdges` 保持 8 m 原点数（车辆索引对齐）；
    - three 后端与 Cesium 融合多边形路径统一改用 `_buildRenderBand` 的渲染带（`_bandEdges` 仍写基带）；未声明 `coversRegion` 的普通 heightProvider 不触发细分，行为不变。
  - 修复 V 型锐角路口楔形缝隙：`junctionClip.ts` 对靠主干一侧的支路边线在离开走廊后的一段距离内平滑向主干路缘展开再收回原边线（垂直 / 大角度接入保持原形状不变）。
  - 修复拖动道路控制点时整个场景跟着移动：`Road.ts` 在 canvas 捕获阶段监听 `pointerdown/mousedown`，命中控制点立即锁定 `screenSpaceCameraController`（早于 Cesium 相机控制器），松开恢复。
  
  - 控制器拖拽固定改由捕获阶段原生 pointer 事件接管：命中控制点后阻止 Cesium 相机控制器/笔刷收到 pointerdown，拖拽移动与松开走 window pointermove/pointerup，避免不同位置出现「有时带动场景、有时不带动」；同时恢复融合后道路控制点拖动（渲染期按最新几何实时重新裁切）。
  
  - 拖动卡顿优化（保持融合与模型贴合不变）：拖拽时手柄/切线杆即时更新，完整路面与岔路口精确重渲染通过 rAF 每帧最多合并一次，松手补一次最终精确渲染；混合贴地横向坡度探针改走便宜的地形 provider，模型来源站的边线与细分边线不再逐点做模型深度拾取。
  
  - 修复 V 型融合「多出一块」：移除离开走廊后向主干路缘展开的楔形填充；改为把过渡封口折线沿主干路缘向走廊内收 0.6m，让支路端头压在主干路面下由主干盖住接缝，既无发丝缝也不向走廊外扩张。
  
  - 修复拖动后模型上道路出现锯齿/弯曲：混合贴地时模型来源站的横向坡度固定为 0（沿模型面平铺），不再用模型下方的地形探针计算坡度，避免逐站坡度正负跳变拧歪边线。

## 1.16.0 - 2026-12-24

### 新增 / 变更（Added / Changed）

- - Road 道路模块新增道路融合能力：支持端对端（直边）与斜边（岔路口）自动识别融合，新增 `beginMerge / exitMerge / mergeRoad / unmergeRoad / getFusions / getJunctions` 与 `merge / unmerge / routeRequired` 事件；每次融合保存完整快照，支持按 LIFO 取消融合并还原道路与车辆绑定；已融合道路锁定几何编辑并在删除时级联清理关联。
  - Road 新增车辆多段路线：`VehicleBindConfig.route / routePolicy`、`setVehicleRoute / getVehicleRoute / routeChange`，支持跨岔路口拼接多段路径，`RoadThreeLayer.updateVehiclePath` 原地替换 three 车辆路径且保留进度。
  - Road 贴地方式新增 `clamp: 'model'`（贴模型表面）：支持外部 `RoadModelHeightProvider` 与 Cesium 深度 / `CLAMP_TO_3D_TILE` 采样、异步高精度重烘焙、`pickPosition` 拾取与 `perPositionHeight` 路面渲染。
  - 示例页 `road` / `road-terrain` 增加「贴模型表面」选项、道路融合开关、融合关系与取消融合操作、车辆路线指派面板；`roadCore` 新增 `detectRoadMerge / projectPointToCenterline / normalizeRoute / sameRoute / mapVehicleOffsetAfterMerge / mapMergedOffsetToOriginal` 纯函数。
  - Road 贴地方式新增 `clamp: 'mixed'`（混合贴地）：同一条道路可按控制点期望来源（`auto / model / terrain`）与 `surface.mixed`（`mode / blendMeters / maxBlendStep / fallback`）在模型与地面之间多次切换，支持平滑过渡、高差保护硬切换、`getClampSamples` 采样诊断、`setPointClamp` 控制点来源编辑；车辆路径、多段路线、端对端融合配置校验、斜边融合与取消融合快照、存档往返均联动；示例页增加混合贴地参数、控制点来源列表与采样诊断告警。
  - Road 融合支持连续多次融合：已融合（含岔路口 / 历史融合记录）的道路可继续端对端延伸或作为支路再并入其他主干 / 挂接新支路；端对端合并迁移目标路岔路口、支路引用与融合记录，取消融合时按 `branchTransfer` 还原原挂接与岔路口；`detectRoadMerge` 对端点顺接的小缺口优先判为端对端，不再把已有岔路口的主干误判为斜边支路。

## 1.15.1 - 2026-12-23

### 修复（Fixed）

  - 地形编辑阶梯优化--新增「阶梯平滑」笔刷：
   - `TerrainEditBrushOptions.mode` 增加 `terraceSmooth`，沿整条笔迹停顿/抬笔后统一结算，按台阶落差识别台面标高整平台面、把上台面与立面相交的棱边做成 R 圆角、按低位抹平立面 V 形锯齿并保留整级台阶落差，非台阶区自动退回普通平滑（普通 `smooth` 保持 3×3 均值）。同时修复整平关闭「削切竖立面」时把之前开挖出的台阶壁一并削掉的问题，并将竖立面保护掩膜的外扩范围由 5m 收窄到 1.5m，避免窄台面整平没效果。

## 1.15.0 - 2026-12-22

### 新增 / 变更（Added / Changed）

- 地形笔刷（`TerrainEdit`）下沉 / 整平 / 抬升精细化：
  
  - 台阶落差 `maxDelta` 最小支持 `0.01m`，0.01m 与 0.1m 在平地上分别精确下降对应深度，不再被 0.5m 下限卡住。
  - 下沉只削不填，斜坡下坡侧不会被抬成一圈围栏；新增 `edgeFollow` 选项，关闭后圆内直接硬切到目标平面、不弯曲贴靠周围台阶，方便叠出清晰台阶；新增 `targetHeight` 指定固定目标高程。
  - 下沉拖动改为圆形笔刷沿整条轨迹连续扫掠（圆角胶囊），目标面按路径起点 / 中点 / 终点三处原地面高度沿路径弧长分段线性插值并绑定台阶落差 / 累计下沉深度，整条轨迹形成平滑斜面而不是逐点复印原地面凹凸（否则坑底会随原地面台阶、坑洼出现波浪起伏）；拖动中不累加，按住静止才逐拍加深。
  - 下沉 / 整平光标改为水平圆盘并严格以鼠标命中点为中心，消除鼠标与笔刷偏移；下沉关闭“边缘跟随”时显示半透明紫色填充。
  - 整平不再受台阶落差逐级限深：整片笔刷范围一次压平（只削不填，圆边碰到的低台阶不会把整片多压一节）；按住静止不再逐拍下沉；填写目标高程时按指定标高整平。自动整平改为按笔刷中心路径各点的当前地面高度（路径段内线性插值）作为局部目标平面，只削高侧、不填低侧，拖到更低处不再把已刷过的整段区域重新压到全局最低点，同一区域反复整平稳定收敛、不会越刷越深。整平改为鼠标移动期间只收集轨迹点，停稳或松手后再统一取点执行；新增 `cutVerticalFaces`（默认 `true`），关闭后跳过原地形近垂直陡壁，不再削切竖立面。
  
  **行为变更与迁移**：`level` 自动整平不再按 `maxDelta` 逐级推进，改为整片压到中心路径最低点；需要固定绝对标高请传 `targetHeight`。`lower` 不再按逐格量化生成碎台阶，拖拽深度与 `maxDelta` 关联且不再沿坡越拖越深。
  
  同步更新地形编辑指南（中 / 英文）与单元测试。
- 新增地形模板 `terrace`（等高线式梯田 / 露天矿台阶），按原地形高程映射成「平盘 + 陡坡面」周期台阶，只削不填；支持 `stepHeight`（台阶高度，默认 6m）、`benchWidth`（平盘宽度，默认 10m）、`slopeAngle`（边坡角，默认 60°）。`TerrainPlan` 的 `template` 步骤同步支持 `terrace` 及 `benchWidth` / `slopeAngle` 参数。

### 修复（Fixed）

- 修复地形编辑示例页天地图底图加载：移除 `Viewer` 构造参数中的 `imageryProvider`，改为 `baseLayer: false` 后手动加载 `img` / `cia` 两层 WMTS，并修正 URL 模板与 `t0~t7` 子域，影像可正常显示；示例面板同步补充目标高程、边缘跟随与台阶落差提示。
- 修复整平关闭 `cutVerticalFaces`（取消「削切竖立面」勾选）后仍会削伤陡壁、或反过来把整片陡坡误当立面导致抹不平并留下零散破坏条带的问题：
  
  - 竖立面识别改为按「坡折」判据（二阶差分 + 局部陡坡），能抓住被世界地形瓦片插值摊宽的梯田坎 / 坑壁的壁顶与壁脚，再向外扩约 5m 覆盖整条壁面与肩部；均匀陡坡没有坡折，照常整片抹平，不再只刷出零散窄条。
  - 旧的单格 75° 判据会整片漏检真实陡壁；改用绝对坡度阈值又会把整座陡坡山体误判成竖立面，两版问题一并修正。
  - 陡壁核心再沿陡坡连成完整屏障，整平只作用于落笔点所在、未被立面隔断的连通区，不会再越过立面刷到背后高地。
  - 修复整平「越压越不平」：自动目标面改为沿整条轨迹做最小二乘线性拟合并迭代剔除路径上的坑洼 / 凸起异常点，不再逐点复印当前地面；反复拖动穿过低洼时不再把两侧平台削出沟。
  - 竖立面判定改用原地形基准：整平 / 下沉自己刷出的残壁与收边不再被误当成「立面」屏障把平台切碎；原地形陡壁 / 梯田坎 / 坑壁及其背后仍完整保留。
  - 越壁判定增加「落笔点→格子的连线不得穿过壁面」，不依赖壁面围成闭环，壁端、贴壁落笔、拖动跨壁都不会刷到背后。

## 1.14.0 - 2026-12-20

### 新增 / 变更（Added / Changed）

- feat(water): 水域契约与纯函数 — 新增 `libs/water/waterCore.ts`（洪泛盆地、marching squares 岸线、静态/河流统计、路径重采样/沿程水位/ribbon 构建、快照校验与视觉配置解析）；`TerrainEdit` 新增只读访问器 `getRegionGridRef(id)` 与 `heightdirty` / `regionschange` 只读通知钩子（无监听者零开销，不改任何既有 API 与行为）。
- ### 水域绘制：独立静态水体 + `cesium_dev_kit/water-edit` 子路径 + 水体视觉全局配置
  
  - 新增 `WaterEdit` 插件（`libs/WaterEdit.ts`、`libs/water/waterCore.ts`、`waterShader.ts`、`waterLayer.ts`、`waterSampler.ts`）与独立子路径导出 `cesium_dev_kit/water-edit`（`singleImport/WaterEdit.ts`，支持 `new WaterEdit(viewer, Cesium, options)` 与单模块混合构造），并接入 `createKit()` 的 `kit.waterEdit` 与 TwinScene 适配器。
  - 支持多编辑区（scope）：独立模式下按落点自动创建 scope（默认尺寸 = `radius × 2`，下限 200 m；可配置 `scopeSizeMin` / `defaultScopeSize`），支持切换活动 scope、显隐、层级，以及每 scope 内水体的增删改查（`addWater` / `setWaterLevel` / `setWaterArea` / `removeWater` / `listWaters`）。
  - 水体视觉选项在 `WaterEdit` 选项内全局可配（`visual` / `defaultsByType` / `setVisualOptions` / `getVisualOptions`），优先级为 `body.params > defaultsByType > 用户显式全局 visual > 注册表类型默认 > 内置默认`；热更新视觉与水位调整只改材质 uniform / mesh 位置，不重建几何、不重传高度纹理。
  - 新增基于高度场的水面着色：`ThreeWaterLayer` 每个 scope 维护一张高度纹理（WebGL2 + 浮点线性过滤时自动 `float/high`，否则回落 `rgba16/medium` 或 `uint8/low`），脏矩形合帧上传（`markDirty` / `flushNow`），无水体时零 draw call、零纹理；支持 `warmup()` 预编译材质变体。
  - 新增独立快照导入导出：`exportData()` / `exportAll()` / `importData()`（含高度场 base64 编解码），以及非法快照在变更前校验拒绝、未知水体类型降级为 `pond` 并保留 `declaredType`。
  - 新增示例页 `src/views/example/tools/water/index.vue`（放置湖泊、水位调整、视觉面板、导入导出与性能统计）。
  - 新增测试 `tests/waterEdit.m1.test.ts`（15 项）与 M0 契约/钩子/依赖测试；`npm run typecheck`、`npm run build:lib`、`npm run check:exports` 均通过。
- ### 水域绘制：河流 / 溪流（stream / river）全链路
  
  - `WaterEdit.addWater()` 支持 `type: 'stream' | 'river'` 的折线 `path`：独立模式自动按路径包围盒创建/复用 scope（`resolvePathScope`，沿程默认宽度 stream 4 m / river 16 m，可被 `defaultsByType` 覆盖，显式 `width` 最高优先）；host 模式写入活动区域。
  - 沿程水位规则：缺省 level 的节点按 scope 高度场采样 + `bankFreeboard`（默认 0.5 m）并强制非递增；所有节点显式给 level 时必须非递增，倒坡在创建 scope / 修改状态前拒绝（`INVALID_ARGUMENT`）；`<2` 节点、超节点上限、`width ≤ 0` 同样在变更前拒绝且不产生任何副作用。
  - 渲染层支持河流 ribbon：`buildWaterRibbon` 按步长重采样并封顶 ≤ 4096 顶点，`_buildRibbonGeometry` 写入 `aLevel`/`aParam`，材质走 `WATER_LEVEL_PATH` 变体；`setWaterLevel` 对河流整体平移所有节点只更新 `uLevelOffset` 与 `mesh.position`；`setVisualOptions` 只改 uniform，水位/视觉热更新均 0 几何重建、0 纹理上传；修复 ribbon 形状 key 与构建 key 不一致导致每次同步都重建的问题（`shapeKey` 统一为「路径|宽度|分段|scope bounds → 可视档位」）。
  - `setWaterPath()` 支持更新河流中心线/宽度并校验非递增水位与宽度 > 0（非法在变更前拒绝、状态不变）；`setWaterArea()` 对河流类型拒绝并提示改用 `setWaterPath`。
  - `drawPath` 交互草稿：`setTool({ mode: 'drawPath', type: 'stream'|'river' })` 自动补默认宽度，`getDraftPath` / `undoDraftPathNode` / `cancelDraftPath` / `finishDraftPath` 完整可用，完成时按地表采样 + freeboard 重建沿程水位；配套更新示例页 `src/views/example/tools/water/index.vue` 增加「手绘河流（右键结束）」与 Backspace 撤点、草稿计数。
  - 新增 `tests/waterEdit.m2.test.ts`（13 项）：默认宽度与 `defaultsByType`、path 非法拒绝无副作用、`setWaterPath` 校验与增量重建、`setWaterLevel` 整体平移 0 重建、视觉热更新 0 重建、注册表默认视觉（stream maxDepth 3 / river 6、shoreWidth 0.2）、多区域路径自动建 scope、混合快照往返深等、ribbon 4096 顶点封顶、drawPath 草稿 API、非法快照 path 拒绝。
- ### 水域绘制 M3：组合门面 TerrainWater（组合绑定、多区域、联合导入导出）
  
  - 新增 `libs/TerrainWater.ts`（`TerrainWater` / `TerrainWaterInstance`）：通过注入 `WaterHeightHost` 把 `TerrainEdit` 的多区域只读格网视图（`getRegionGridRef`）、`heightdirty` 脏矩形通知、`regionschange` 生命周期与 `pickSurface` 落笔拾取桥接到 `WaterEdit`；`scopeId === regionId` 1:1 同步（create/remove/active/visible/zindex/update/clear/import/全局 clear），水域侧不改 `TerrainEdit` 数据层与 `surfacechange` 语义。
  - 工具仲裁：`setTool('terrain' | 'water' | 'none')` 互斥（进水域关闭地形笔刷、进地形关闭水域工具；无区域切地形保持 none 并抛错）；`setStrokeRoute` 透传地形笔刷路由；`clearRegion(id, { keepWaters })` 默认保留水体按新地形重切，`keepWaters: false` 同步清空该区水体。
  - 遗留 `view.waterLevel` 迁移：组合模式下首次新增水体时自动把旧水面转为 `legacy` 水体（沿用旧水位）并调用 `terrainEdit.setWaterLevel(null)`，只迁移一次避免双层水面。
  - 联合导入导出：`exportAll()`（组合信封 `cesium_dev_kit:terrain-water` v1：v2 地形 + 水域，scope 不含 grid）、`exportData()`（单活动区域：v1 地形 + 当前区域水域）、`importData()` 自动识别组合信封 / 旧地形 v1·v2（连字符与下划线 `kind` 均兼容，旧地形导入后水域清空）/ 纯水域快照；组合信封先全量校验（含 scope 引用 region 校验）再按「备份 → 导地形 → 刷新 host → 导水域」执行，任一失败回滚并抛出，校验失败不改原状态；未知 kind 拒绝。
  - 聚合事件 `terrainWater.on('change')`（`source: 'terrain' | 'water'`、`regionId/regionIds`、`heightsChanged`、`watersChanged`），底层 `surfacechange` / `waterchange` 语义保持不变；`clear()` / `dispose()`（解绑 host，保留外部注入实例并支持重复调用幂等）。
  - `createKit()` 挂载 `kit.terrainWater` 与 `ResModulesType.terrainWater`，销毁顺序调整为 `_terrainWater → _waterEdit → _terrainEdit → _threeJs`；`libs/index.ts`、`index.ts` 与单入口子路径 `cesium_dev_kit/water-edit`（`singleImport/WaterEdit.ts`）导出 `TerrainWater` 及类型。
  - 新增示例页 `src/views/example/tools/terrain-water/index.vue`（地形 / 放湖 / 手绘河流工具互斥切换、多区域列表与按视野追加、保留或清空水体、组合信封导入导出、性能统计）。
  - 新增 `tests/terrainWater.m3.test.ts`（15 项）：host 区域↔scope 映射与活动区同步、三种调用形态互不影响、heightdirty 脏区单区上传 0 几何重建、regionschange 全生命周期同步、pickSurface 注入、setTool 互斥、clearRegion 保留/清空策略、遗留 waterLevel 迁移仅一次、组合信封 exportAll/exportData 往返深等、旧 v1/v2（含下划线 kind）导入清空水域、非法信封/scope 引用不存在区域拒绝且原状态不变、纯水域快照导入与不匹配拒绝、聚合事件与 dispose 解绑、clear、子路径导出检查。
- ### 水域绘制：性能降级、预热、基准验证与发布收尾
  
  - 低档降级（`visual.quality = 'low'`）：高度纹理编码 `uint8`、纹理边长封顶 `min(textureMaxSize, 256)`（WebGL1 仍补 2 的幂）、材质 `uDetail = 0`（关闭波纹/岸线细节分支）、平面细分与 ribbon 步长同步减半。
  - 材质预热 `WaterEdit.warmup()` → `layer.warmup(false/true)`：编译 plane / path 两个材质变体，重复调用不重复编译、不残留 mesh 与 draw call。
  - 多区域同 id 水体定位加固：`setWaterLevel` / `setWaterArea` / `setWaterPath` / `removeWater` 增加可选末位参数 `scopeId`，多 scope 下 `w-1` 重名时可精确定位；不传时保持原有「首个匹配」语义。示例页 `tools/water` 列表与操作已携带 `scopeId`。
  - 新增 `tests/waterPerf.m4.test.ts`（8 项）：纹理能力探测 / 模式矩阵（webgl2 × floatLinear × quality × force）、低档 256² 与减面、warmup 两变体一次编译、水位拖拽 100 次与视觉热更新 50 次 0 几何重建 / 0 纹理上传、双 scope 脏矩形合并单区上传、river ribbon 与纯函数基准（顶点 ≤ 4096）、多区域同 id 定位、性能统计字段完整性。
  - 回写 `research/2026-terrain-water.zh.md` 附录 B 实施记录与实测数据（含 headless 基准表与待真机采样项）。
  - 回归结果：`npm run typecheck` 通过；`npm run build:lib` 通过；`npm run check:exports` 通过（104 个入口文件）；`npm test` 39 个文件 620 项全绿；子路径 `cesium_dev_kit/water-edit` 编译产物可导出 `WaterEdit` / `TerrainWater` / `createWaterAdapter` / `createTerrainWaterModule`。

### 修复（Fixed）

- ### MCP 完善多区域地形编辑支持
  
  - `TerrainEdit.ts`
    - 类文档补充「多区域编辑」章节：区域增删切换、笔刷路由、显隐/叠放、`exportAll()` v2 与 `importData()` v1/v2 兼容说明。
  - `TwinScene.ts`
    - `createTerrainAdapter().capture()` 优先调用 `exportAll()` 采集 `version: 2` 多区域快照，返回值空或旧实例时退回 `exportData()`；restore 仍由 `importData()` 兼容 v1/v2。
  - MCP `scene.mjs`
    - `scene_get` 支持多区域地形 v2 节点：输出区域数、活动区域、整体高程/高差、合计挖填方、隐藏区域数与各区域明细（id/范围/多边形点数/挖填方/显隐）。
    - `validateScene` 对 `version: 2` 缺少 `regions` 或 `regions` 为空给出提醒。
  - API 索引与文档
    - 重新生成 `docs/api-index.json` 并同步到 `mcp/assets/api-index.json`，TerrainEdit 摘要已包含多区域说明；更新 `mcp/README.md`。
  - 测试
    - `tests/twinScene.test.ts` 新增适配器优先采集 v2 / 退回 v1 的测试；
    - `mcp/test/tools.test.mjs` 新增多区域地形 `scene_get`、v2 校验与多区域方法索引断言；
    - `mcp/test/smoke.mjs` 索引用例扩展多区域方法检索。

- ### MCP 纳入水域编辑与地形+水域能力

  - API 文档生成（`scripts/gen-api-stubs.mjs`）
    - 为 `WaterEdit`、`TerrainWater` 补充中英文分类（水域编辑 / 地形与水域）与侧边栏排序；
    - 两个 Facade 类改用源码文件头部 JSDoc 作为类说明，替换原先泛泛的工厂注释。
  - API 索引
    - 重新生成 `docs/api-index.json`、`docs/llms*` 与示例页，并将新索引同步到 `mcp/assets/api-index.json`；
    - 现包含 `WaterEdit`（41 个方法）、`TerrainWater`（13 个方法）以及 `water` / `terrainWater` 示例，AI 可通过 MCP `search` / `get_class_doc` / `get_example` 检索水域绘制、多区域、视觉配置、导入导出、草稿拾取点与组合门面能力。
  - MCP 场景工具（`mcp/src/lib/scene.mjs`）
    - `scene_get` 支持 `kind: 'water'` 自定义节点：汇总区域数、湖泊/河流数量与活动区；
    - `validateScene` 对水域节点缺少 `scopes` 数组给出提醒。
  - MCP 工具描述与文档
    - 更新 `search` / `get_class_doc` / `get_example` / `scene_get` 描述与 `mcp/README.md`，补充水域编辑、`TerrainWater`、示例与场景读取说明。
  - 测试
    - `mcp/test/tools.test.mjs` 新增水域节点摘要、缺失 `scopes` 校验、API 索引水域类/方法/示例断言；
    - `mcp/test/smoke.mjs` 索引新鲜度守门扩展至 `WaterEdit`、`TerrainWater`、`water` / `terrainWater` 示例及水域核心方法。
- ### 1. 水体数据模型新增可选半径 `radius`
  - `waterCore.ts`
    - `WaterBody` / `TerrainWaterBodySnapshot` 新增可选 `radius?: number`（湖泊/池塘平面半径，单位 m）。
    - `validateWaterBody` 校验 `radius` 必须为正有限数；`bodyToSnapshot` / `bodyFromSnapshot` 完整往返保留。
  - `WaterEdit.ts`
    - 独立模式与组合模式的静态水体创建时，将 `options.radius ?? _tool.radius` 写入 `body.radius`。
    - `cloneBody` 补齐 `radius` 拷贝，避免导入导出、列表返回丢失该字段。
  
  ### 2. 平缓地形湖泊按圆形渲染（真实坑塘保持盆地形状）
  - `waterLayer.ts` `_syncBasinMask`
    - 盆地 mask 缓存 key 增加 `radius` 与 `area` 长度。
    - 当静态湖泊无手绘边界（无 `body.area`），且 `floodBasin` 连通盆地覆盖 scope ≥ 70% 格点（判定为平坦/无坑约束）时，在连通盆地 mask 上叠加圆形径向衰减（半径取 `body.radius`，缺省取 scope 短边 30%；72%~100% 半径区间 smoothstep 平滑收边），再走既有两次高斯平滑与纹理采样，得到圆润岸线。
    - 组合模式真实地形坑塘（盆地占比 < 70%）仍严格沿连通盆地渲染，不被强制画圆。
    - 水位拖拽热路径仍 0 mask 重算 / 0 纹理上传（key 不含水位）。
  
  ### 3. 湖泊水波增强
  - `waterShader.ts`
    - 湖泊分支在原有双层 fbm 漂移基础上，新增两组交叉方向行进涌浪（相位受噪声扰动）+ 波峰高光条纹；
    - 调整波幅/高光增益并同步 alpha 起伏，水面可见持续流动的波纹与反光闪烁；河流分支同样受益于增强后的通用增益。
  
  ### 4. 测试
  - `tests/waterVisual.wave.test.ts` 新增 2 项：
    - 平缓地形带 `radius` 的湖泊 mask 为中心满值、四角裁掉、边缘存在平滑过渡灰度；
    - `radius` 校验与快照往返。
- ### 修复（Fixed）
  
  - 修复水域示例「没有视觉聚焦」：`tools/water` 与 `tools/terrain-water` 初始化后把相机聚焦到默认区域（`camera.lookAt` + `lookAtTransform(IDENTITY)` 交还自由视角），组合示例在 `terrainEdit.setArea` 完成后取景。
  - 修复独立水域示例「放置湖泊 / 手绘河流无效」：`createKit` 的 `kit.terrainWater` 改为首次访问时才创建并绑定 host，`kit.waterEdit` 默认保持独立模式（之前急切构造 `TerrainWater` 会把共享的 `waterEdit` 预先绑成组合宿主，无地形区域时落笔被拒）；`TerrainWater` 构造后立即 `refreshHostScopes`，延迟创建也能同步已有区域。
  - 修复真实浏览器中水面完全不可见：
    - 水面 `ShaderMaterial` 补齐 `logdepthbuf` 顶点/片元 chunk，与 ThreeJs 固定开启的 `logarithmicDepthBuffer` 同量纲，避免被地形深度测试整片剔除；
    - 高度纹理 UV 按 `(size - 1) / segments` 映射 texel，修复 WebGL1 2 的幂补齐 / 低档封顶时采样错位导致的整片 `discard`；
    - 水域渲染根与 `RoadThreeLayer` 一致直挂场景根，顶点直接使用 `positionToWorldVector` 的 ECEF-原点坐标，避开 `childrenGroup` 旋转链；
    - `WaterEdit` 落笔 `auto` 水位以落点地表 +0.5 m 为基准，保证落点处可见并向低处铺开；
    - 渲染能力探测在 `initThree` 前不缓存保守档位，场景就绪后重新探测（不再永久停在 `medium/rgba16`）；`pickWaterGround` 去掉不必要的 `Cesium.SceneTransforms` 前置判断。
  - 示例交互：水域独立示例定时刷新草稿节点数，手绘河流落点时面板实时反馈。
  - 自测：`npx vitest run` 水域相关 6 文件 84 项通过；`npm test` 39 文件 620 项通过；`npm run typecheck`、`npm run build` 通过。
- - 示例路由补充：`public/testMenu.json` 的 tools 菜单新增「水域绘制」（`tools/water` → `example/tools/water/index`）与「地形+水域」（`tools/terrainWater` → `example/tools/terrain-water/index`）。
  - 修复两个示例页整页空白：根容器与地图/Three 容器改为 `height: 100vh`（与其它工具示例一致，原 `height: 100%` 在路由容器下高度为 0 且 `overflow: hidden` 裁掉面板与画布），并修正水域示例模板误用未定义计算属性 `selected` → `selectedWater`。
- - 湖泊水深与体积感增强：`depth = 水位 - 坑底高度` 逐像素计算；在盆地 mask 同步时记录坑底最低点 `basinMinHeight`，按当前水位自适应生成 `uDepthRange = clamp((level - minH) × 0.45, 0.6, 120)`，使浅水→深水过渡铺满整个坑而不因坑深饱和成单一深色；
  - 水位拖拽时仅更新 `uLevel` / `uDepthRange` uniform，不重算盆地 mask、不重传纹理；
  - 浅水透明度降低（`opacityMin × 0.55`）并加 gamma 过渡，浅水区透出坑底与坑壁、深水区收深，呈现“水装在坑里”的层次感；
  - 地形高度变化 `flushNow` 后同步重算 `basinMinHeight` / `uDepthRange`。
  - 自测：`tests/waterVisual.wave.test.ts` 补充 `uDepthRange` 自适应断言；`npm test` 40 文件 625 项通过，`npm run typecheck`、`npm run build` 通过。
- ### 手绘河流拾取点标记
  
  - `WaterEdit.ts`
    - `WaterPathDraftNode` 新增可选 `height?: number`，手绘落点时记录拾取点地表高程。
    - 新增 `_draftMarkers` 与 `_syncDraftMarkers()` / `_clearDraftMarkers()`：通过 Cesium `viewer.entities` 在每次落点处绘制 point 标记（普通点青蓝色、最后一个点琥珀色高亮，抬高 0.8m 且 `disableDepthTestDistance=Infinity` 保证地形上方清晰可见）。
    - 落点后立即同步标记；撤销、取消、完成绘制（`finishDraftPath`）、切换 / 关闭工具（`setTool` / `enableTool(false)`）及 `dispose` 时全部移除。
    - 草稿路径 ≥2 个点时额外绘制琥珀色 polyline 预览连线（`_draftLine`），展示当前河道走向；撤销到 1 点或完成 / 取消 / 关闭 / 销毁时与拾取点一并删除。
  - `tests/waterEdit.m2.test.ts`
    - 新增草稿拾取点测试，覆盖落点生成、位置/高亮、撤销、取消、绘制完成删除、关闭工具与销毁清理。
- - `tools/terrain-water` 示例水位滑条改为动态范围：跟随选中水体实际水位生成 `min = floor(level - 80)` / `max = ceil(level + 120)`，支持坑底为负高程（如 -20.5 m）的湖泊；切换选中水体或新放湖时同步范围与水位值，`refresh` 时自动扩展范围避免拖动跳变。
  - 湖泊岸线平滑：盆地 mask 编码前做两次可分离 `[1,2,1]` 高斯平滑（等效 5-tap）并按高度纹理尺寸双线性重采样，把网格阶梯边界变成连续过渡灰度；片元端再加细微噪声扰动岸线 + `smoothstep(0.10, 0.80)` 软阈值，消除第一次放湖时方方正正的边缘。
  - 测试补充：`tests/waterVisual.wave.test.ts` 增加中间灰度断言（确认平滑过渡非二值方格）；`npm test` 40 文件 625 项通过，`npm run typecheck`、`npm run build` 通过。
- - 湖泊边缘去方块 / 收进地形坑：为带 `seed` 的静态水体引入连通盆地 mask（复用 `floodBasin` 纯函数，仅与落点连通的洼地可渲染），片元采样 mask 软边渐隐；水位变化不重算 mask（拖拽热路径零重传），仅在地形高度变化（`updateGrid` / `flushNow`）时按新地形重算。最低可见水深提高到 2 cm + smoothstep 岸线渐隐，消除与等高/编辑平面贴合处的 z-fighting 方块。
  - 河流流动效果：`uTime` 通过 `Mesh.onBeforeRender` 随真实帧推进（此前恒为 0）；河流着色改为沿 `aSide + vParam` 的滚动 fbm 流纹与高光条纹，河岸噪声扰动 + 软收边 + 首尾收口；`uFlowSpeed` 改用真实路径长度估算且保证平地河道有可见流速。ribbon/plane 几何补齐 `aSide` 属性。
  - 湖泊水波：片元着色器增加两层不同方向漂移的 fbm 水波 + 高光闪烁（幅度由 `waveStrength` 控制），视觉热更新仍只改 uniform。
  - 新增 `tests/waterVisual.wave.test.ts`（5 项）：logdepth chunk、盆地 mask 连通性 / 缓存、地形变化重算、`uTime` 帧推进、河流材质变体。
  - 自测：`npm test` 40 文件 625 项通过；`npm run typecheck`、`npm run build` 通过。

## 1.13.2 - 2026-12-19

### 修复（Fixed）

- fix(road): 道路控制点与沿程车辆贴地修复
  
  - 控制点 / 端点手柄按地表高程抬到路面上，不再钻进路面下
  - 沿程车辆沿路面纵向坡度俯仰：上坡 / 下坡时前后轮都贴着路面，不再车头翘起、车尾陷进路面
  - 沿程车辆高度改为贴「路面带表面」（左右边线 `clampEdge` 限幅后再横向插值）：宽路、陡横坡下不再整体埋进路面带（此前可差出十几米）
  - 路面深度偏移改为「随视距的比例量 + 绝对下限」：近景车辆不再被路面盖住，远距离路面也不再被地形啃成断续虚线
- fix(terrain-edit): 多区域地形编辑贴图变灰 / 卡顿修复
  
  - 全局并发闸门 + `requestImage` 走 Cesium 每服务器限流，多区域同时烘焙不再把影像服务打爆
  - 烘焙排除注记层，避免注记瓦片干扰影像分支
  - 影像服务 `429` 使用专属退避与失败缓存，不再反复重试一直停在灰色顶点色
  - 探针失败不再当作黑瓦降级，避免误判整块贴图变灰
  - 活动区域切区 / 新增区域前把已烘好的影像缓存进 `_viewBakes`，旧区转为只读视图时直接复用；修复「新增一个编辑区域，前面编辑好的区域变灰」
  - 修复探针 / 单张瓦片请求在 Cesium 单服务器额度暂时占满时的处理：等待重试而不是立刻判限流失败；单张超时受整张烘焙剩余预算约束，避免快档结果被外层超时丢掉
  - 补漏阶段对仍缺失的底图瓦片用低层级父瓦片对应子块兜底，不再把画布底色 `#6b6f5f` 灰绿块留在贴图上
  - 修复多区域重叠时的穿孔：低层只读视图只在高层的实际裁剪环（有网格覆盖处）内让位，不再按高层整块多边形隐藏，避免高层未编辑处「无地形、无块面」透空
  - 修复「一边可编辑、一边不可编辑」时抬升地块边缘出现黑色虚空及相邻区域缝隙：不再生成额外土色裙边；改为采样并渲染编辑区域外沿一圈真实地形作为带影像的过渡斜坡（外沿 2 圈用于法线差分），并把掩膜 alpha 延伸到外沿；活动/只读网格都纳入边界格，抬升面自然接回原地形，不再从裁剪洞侧面透出背景
  - 修复连续添加多个编辑区域（5~10 个）时旧区域长时间灰块：只读视图快档队列从严格串行改为最多 2 路并行；高清升档单独排队，必须等活动区贴图和所有快档都空闲后才运行，新贴图任务到来立即让路，不再让旧区域的 1024 瓦升档抢占全局瓦片槽拖死后续区域；升档被让路后自动放回队列稍后继续

## 1.13.1 - 2026-12-17

### 修复（Fixed）

- ### 修复 Fixed(terrain-edit): 多区域编辑四处体验问题
  
  - 首张贴图改为原地换 `map`（材质一开始就编进影像分支 + 1×1 占位白图），不再走整块重建；贴图烘焙支持 `shouldCancel`，切区/新请求立即停止旧瓦片请求，避免多区域并发把影像服务打成 429、一直停在灰色顶点色
  - 区域模式下 `_renderBoundary()` 同步清掉 three 侧 `terrain-edit-rim` 方框（此前只在下次 `_rebuild()` 才消失）
  - `Road._positionsFromLngLat()` 支持 `heightProvider.coversRegion()`：编辑区内顶点逐个取真值、不做隔站插值与尖刺回拉；`_roadTouchesBounds()` 改为线段-矩形求交，跨区路段不再漏刷
  - 拾取 `_pickGridCandidate()` 增加水平足迹 slab 求交裁剪射线区间，多区域 pointermove 不再逐块空跑 384 步
  - 演示页收笔/增删区域时不再重复触发全量道路重建与延时重贴；高程缓存作废不再拷贝整张 key 数组

## 1.13.0 - 2026-12-17

### 新增 / 变更（Added / Changed）

- feat(terrain-edit): 多区域改造 M0 —— 固定局部原点、收敛渲染上下文、新增 `surfacechange` 事件
  fix(road): 地形重建后道路自动重新贴地
  
  多区域地形编辑的前置重构（对外行为保持兼容，旧 API 一行不用改）。
  
  ### 新增
  
  - `terrainEdit.on('surfacechange', handler)` / `off()`：地表变更事件总线。
    在 `setPolygon()` / `setArea()` / 收笔 / `apply()` / `applyTemplate()` / `undo()` /
    `importData()` / `importHeightField()` / `clear()` 之后派发，负载含
    `kind`、`regionIds`、`bounds`、`heightsChanged`、`version`、`at`。
    没有监听者时只累加版本号，不构造负载 —— 老代码零开销。
  - `TerrainEditModuleOptions.origin`：局部坐标原点的取法，默认 `'first-region'`
    （取第一块编辑区中心并锁定），可选 `'scene'` 或 `[lng, lat]`。
  - `terrainEdit.getOrigin()` / `setOrigin(lng, lat)`：读取 / 主动重锚原点。
  - `terrainEdit.sampleHeight(lng, lat, { fallback: 'none' })`：范围外返回 `null`，
    把兜底交给调用方（道路 / 贴地模型用它比 LOD 值更稳）。默认 `'rendered'`，行为不变。
  - `road.refreshSurface({ bounds?, roadIds?, immediate? })`：按当前高程来源重新贴地，
    重烘路面、端点手柄与沿程模型；默认 120ms 合并，`immediate: true` 同步执行。
    `createKit()` 已自动把 `terrainEdit` 的 `surfacechange` 接到它上面，
    `kit.dispose()` 时摘除。
  
  ### 变更
  
  - **three 局部坐标原点不再随重建移动。** 早先每次 `_rebuild()` 都把 `scene.lngLat`
    改成当前多边形中心，换一块地重建就会把其他 three 对象（道路、模型）的局部坐标一起带偏，
    多区域编辑也无法实现（建第二块时第一块的坐标系被换掉）。
    现在原点只定一次：单区域首次建区与旧行为完全一致（原点就是该区域中心），
    区别仅在**重建到另一个地点时不再挪动原点**。10km 内 float32 精度约 0.5mm，够用。
    需要整体换矿区时显式调用 `setOrigin()`，并自行重建其他 three 对象。
  - 地形裁剪集合、逐帧回调、瓦片进度监听统一收敛到内部 `RenderContext`，
    为后续「一份裁剪集合聚合 N 个区域的洞」做准备；单区域下的调用次数与顺序不变。
  
  ### 修复
  
  - **重建地形区域后道路飘在空中**：路面高程在建路那一刻按当时地表采样后烘进几何
    （`perPositionHeight` 多边形 / three ribbon），地形重建、涂抹、撤销之后没有任何机制
    通知 Road 重烘，路面就停在旧高度上——抬高被埋、挖低悬空。
    现在由 `surfacechange` → `road.refreshSurface()` 自动按事件范围重烘，
    不再需要手动重调 `setHeightProvider()`。老写法仍然有效且兼容。
  - **滚轮缩放后道路整条看不见**：重烘时如果瓦片还没就绪（缩放后必然出现），
    `heightProvider` 与 `globe.sampleHeight()` 同时取不到值，旧实现把顶点落到 `0` 高程
    ——整条路沉到海平面，画面上只剩黄色控制点。现在高程兜底按
    「本次采样 → 落点高程 → 上一点高程 → 该路上次成功烘焙值」取值，绝不再掉到 `0`；
    相邻点里的孤立尖刺（粗细 LOD 混用造成）用三点中值收回，不再拉成竖墙 / 细线。
    另外 `refreshSurface` 批量重建逐条 `try/catch`，一条失败不会让其余道路停在
    「已删未建」状态。
  
  ### 兼容性
  
  - `setArea()` / `setPolygon()` 仍是**替换**语义，`clear()` 仍清空全部，`undo()` 仍只撤销当前块，
    `exportData()` 仍输出 `version: 1` 单块快照 —— 旧调用方的数据与恢复流程不受影响。
  - 新增 9 条 `tests/terrainContext.test.ts`、8 条 `tests/road.test.ts` 用例覆盖原点锁定、
    事件总线、重贴地链路与高程兜底（含「采样全失败不落 0 高程」与尖刺过滤）。
- feat(terrain-edit): 多区域改造 M1 —— 区域数据层（`RegionStore` + 增删切换 API）
  
  多区域地形编辑的第二步。**只落地数据层**：区域表能把 N 块编辑区各自的多边形、
  高度场、撤销栈、水面 / 等高线 / 贴图状态分开存，并支持新增、切换、删除；
  画面同一时刻仍然只渲染活动区域（多视图 / 统一裁剪集合在 M2）。
  
  ### 新增
  
  - `regionStore`（内部）：`RegionStore` 数据表。纯数据、无渲染副作用，
    可在 Node 里单测。`zIndex` 决定渲染顺序（重叠时上层优先，M2 用来做掩膜相减）。
  - `terrainEdit.listRegions()`：区域摘要列表（id / 名称 / 模式 / 包围盒 / 显隐 /
    `zIndex` / `active` / `version`），**不含高度场**，可直接喂给面板。
  - `terrainEdit.getActiveRegion()`：当前活动区域 id（未建区为 `null`）。
  - `terrainEdit.setActiveRegion(id)`：切换活动区域，把画面上的地表换成另一块；
    其他区域的高度场、撤销栈、显示开关原样保留，切回来还是原样。
  - `terrainEdit.addArea(center, options)` / `addPolygon(positions, options)`：
    **追加**一块新区域并设为活动区域。建区失败（地形采样不到等）会回滚，
    不会在表里留下空壳。
  - `terrainEdit.removeRegion(id)`：删一块；删的是活动区域时自动切到最后一块，
    全删完回到未建区状态。
  - `terrainEdit.clearRegion(id)`：把某块推回原始地形，区域本身保留
    （与 `clear()` 的「全清」区分开）。
  - `terrainEdit.exportAll()`：导出全部区域，`version: 2`，可直接交给 `importData()`。
  - `importData()` 现在同时认 v1（单块快照）与 v2（多区域快照）。
  - `surfacechange` 事件新增 `kind: 'region-active'`（切换活动区域）。
  
  ### 变更
  
  - 所有高度变更在派发 `surfacechange` 前会先把工作态写回区域表，
    所以导出、切区、事件负载读到的永远是同一份数据；无监听者时这笔捕获仍然发生
    （它只是几个引用赋值，不拷贝高度场）。
  - `surfacechange` 负载里的 `regionIds` 从固定的 `['region-1']` 改成真实的区域 id。
  
  ### 兼容性（老用户升级不用改一行）
  
  - `setArea()` / `setPolygon()` 仍是**替换**语义：连调两次表里仍然只有一条
    `region-1`，不会堆出两块区域（有用例守着）。
  - `exportData()` 仍然只导当前区域、仍然是 `version: 1`；老存档与恢复代码不受影响，
    改用 `exportAll()` 才会拿到 v2。
  - `clear()` 仍清空全部（区域表一起清），`undo()` 仍只作用于活动区域。
  - `sampleHeight()` / `pickSurface()` / 笔刷的代码路径未改（查询与笔刷路由在 M3）。
  - 新增 14 条 `tests/terrainRegion.test.ts` 用例：区域表增删切换、`setArea` 两次只留一块、
    `exportAll` → `importData` 逐位复原、`exportData` 仍为 v1、`clear()` 清空全部。
- feat(terrain-edit): 多区域改造 M2 —— 渲染与裁剪（只读视图 + 统一裁剪集合 + 显隐层级）
  
  多区域地形编辑的第三步：同屏能同时看到多块编辑区。**活动区域仍走原来那套完整
  管线**（笔刷 / 等高线 / 水面 / 贴图 / 逐帧对齐一字未改），其他区域按自己的高度场
  渲染一块**只读**网格（无笔刷、无等高线），裁剪集合全局只有一份。
  
  ### 新增
  
  - 非活动区域的只读视图：`_syncStaticViews()` 按区域版本号增量重建
    （版本没变直接跳过，收笔 / 切区几乎零成本）。
  - 统一裁剪集合：`_collectStaticClipRings()` 把每块区域的洞口轮廓按**各自格网**的
    高程转成经纬度，与活动区域的环一起并进同一个 `clippingPolygons`。
    Cesium 全局只有一个裁剪集合，每块区域各建一个会互相覆盖。
  - `terrainEdit.setRegionVisible(id, visible)`：显示 / 隐藏某块区域（只读视图跟着出现或消失）。
  - `terrainEdit.setRegionZIndex(id, zIndex)`：调整叠放顺序。重叠时低层在高层范围内
    **让位归零**，避免两层不透明块面压在同一片地表上 z-fighting。
  - 选项 `staticViewTexture`（默认 `true`）：非活动区域是否也烘影像贴图。
    开启时走全局**串行**烘焙队列，并受「最多 4 块 / 800 万像素」预算限制，
    超出的块自动退成顶点色；关掉则一律顶点色。
  - 只读视图的边界侧壁（土色，`_buildStaticSkirt`）：相邻两块是独立格网、顶点不共享，
    接缝三角面必然对不齐，这圈侧壁把 1~2px 的缝兜住。
  
  ### 变更
  
  - `_syncTerrainClip()` 合并「活动区域环 + 其他区域环」，签名把静态环也算进去；
    没有任何环时才撤裁剪（回到原始地形）。
  - `_applyTerrainClip()` 的环支持第三个分量（高程）：静态环自带各区域 `grid.base` 高度，
    用错高度洞会整体平移。
  - 与别的区域**相邻或重叠**时（`_touchesSibling`），两块掩膜的渐隐压到 1 格、
    块边界留白归零（`_fadeCellsFor` / `_maskMarginCells`）。否则两侧各渐隐 2 格、
    各留白 1 格，而底下地形已被统一裁剪挖掉，屏幕上就是一条沿区域边界的黑缝。
  - `clear()` 连同只读视图、烘焙队列、共享材质一起释放；`removeRegion()` 释放对应视图。
  
  ### 兼容性（老用户升级不用改一行）
  
  - 单区域时行为与 M1 完全一致：没有兄弟区域 → `_maskMarginCells` 仍返回原来的留白格数、
    `_fadeCellsFor` 仍返回 2 格，掩膜 / 洞口 / 裁剪环逐位不变（有用例守着）。
  - `setArea()` / `setPolygon()` 仍是替换语义；`exportData()` 仍是 v1 单块快照。
  - `skirtDepth` / `settle` / `followTerrain` 等既有选项语义未改。
  - 新增 11 条 `tests/terrainRender.test.ts` 用例：合并裁剪、静态环自带高程、
    只有静态环也挖洞、环消失撤裁剪、签名去重、相邻判定与渐隐格数、显隐 / 层级开关、
    `clear()` 清空视图。
  
  ### 已知限制（M3 处理）
  
  - 陡壁 UV 没有做 `slopeDrapeOffset` 那套按坡度展开，坑壁几十米仍会被影像拉成竖条；
    活动区域有这层补偿（静态视图目前直接按经纬度取 UV）。
  - 相邻接缝靠侧壁兜底，从极低角度看仍可能看到一条暗线；根治要两块共享边界顶点。
  - 每块只读视图是一次独立重建，区域数量多时切换会有几十毫秒的构建开销。
- feat(terrain-edit): 多区域改造 M3 —— 交互与查询路由（按区域笔刷 / 采样 / 拾取 / 贴地）
  
  多区域地形编辑的第四步：多块区域不再只是「同屏看」，落笔、取高、拾取、贴地
  都能按落点**路由到对应的区域**。默认行为与单区域版本逐位一致（只认活动区域），
  只有传了新参数 / 调了新方法才会走多区域路由。
  
  ### 新增
  
  - `terrainEdit.regionsAt(lng, lat, { visibleOnly? })`：取包含该点的区域摘要，
    按 `zIndex` 升序（最后一个即上层）。包围盒粗筛 + `pointInPolygon` 精判。
  - `terrainEdit.setStrokeRoute('active' | 'top' | 'all')`：笔刷（鼠标涂抹与不带
    options 的 `strokeAt()`）写入哪些区域。默认 `'active'` 只写活动区域。
  - `strokeAt(lng, lat, { mode })` / `beginStroke({ mode })`：单笔指定路由。
    - `'active'`：只写活动区域（旧行为）；
    - `'top'`：写落点命中的可见区域里 `zIndex` 最高的那一块（重叠区刷到上层）；
    - `'all'`：写落点命中的所有可见区域。
    每一块各有独立的撤销基准与锁定标高（`_strokeStates`），跨区刷不会拿 A 的坑底
    标高把 B 整片削平。非活动区域第一次被这一笔碰到时把快照压进它自己的历史栈。
  - `sampleHeight(lng, lat, { regionId? })`：可指定从某块区域取高；不传则按落点
    命中可见区域里 `zIndex` 最高的那块，全不命中才走 `fallback`（默认仍 `'rendered'`）。
  - `placeOnSurface()` 的绑定记录 `regionId`（按落点路由到 `zIndex` 最高的可见区域，
    可用 `options.regionId` 覆盖）；区域高度变化时只刷新落在该区域内的绑定。
  
  ### 变更
  
  - `_sampleSurfaceOnce` / `_sampleActiveGrid` / `_sampleStaticGrid` / `_followVisibleBlend`：
    取高按区域拆分。活动区域仍是老的 settle / stitch / 透明插值语义；非活动区域按只读视图
    的格网高度（+ 其顶点 alpha 掩膜插值）。
  - `_pickEditedSurface` 拆成多候选（活动网格 + 所有只读视图）求交取**最近**命中；
    只读视图在透明处（alpha < 0.02）或被更高 `zIndex` 区域盖住的地方不算命中。
  - `endStroke()` 落定本笔写到的非活动区域：清薄脊、推进记录版本、发 `surfacechange`
    （`regionIds` 含所有受影响区域，`bounds` 取并集）、重建它们的只读视图。
    拖动途中非活动区域只改高度场，不逐帧重建视图。
  - 只读视图影像烘焙结果按区域缓存（`_viewBakes`，键为经纬度范围）：笔刷改过非活动区域后
    重建视图直接复用旧贴图，不再每收一笔就重新拉一遍瓦片。
  
  ### 兼容性（单区域老调用不用改一行）
  
  - `strokeAt(lng, lat)` 不传参数 = `'active'`；鼠标左键涂抹默认同样只写活动区域。
  - `sampleHeight(lng, lat)` 不带 options：命中多边形 → 与旧版本同一套取值；
    多边形外但在格网外扩容差带内仍返回格网高度；格网外走 `fallback`（默认 `'rendered'`）。
  - `pickSurface()` 单区域时候选只有活动网格，与原逻辑一致。
  - `placeOnSurface()` / `_refreshSurfaceBindings()` 不传区域集合时仍是全量刷新。
  - 新增 13 条 `tests/terrainRoute.test.ts` 用例：`regionsAt` 命中 / 未命中 / 隐藏过滤、
    默认只写活动区域、`top` 写上层、`all` 各锁各的标高、持久路由、收笔落定与事件、
    采样重叠取上层 / 指定区域 / `fallback: 'none'` / 格外差带旧行为、绑定记录区域。
  
  ### 已知限制（留待 M4）
  
  - 只读视图的陡壁仍缺程序化岩土（`cutSurface`）与 UV 弧长展开，活动区域开着
    `cutSurface` / `textureDrape` 时两块观感不一致（默认配置下两者都是关的，不受影响）。
  - 相邻区域接缝仍靠侧壁兜底，尚未做边界共享顶点。
  - 拖动途中非活动区域不实时刷新显示（松手才更新），逐帧增量刷新留待 M4。
  - `getMergedHeightField()`、增量历史 / `undoLast()`、`groupId` 合并渲染仍属 M4。
- ### 道路 + 多区域地形：重建区域保留已刷地形、多区域面板置顶、道路网格抗缩放消失加固
  
  #### 示例页 `src/views/example/tools/road-terrain/index.vue`
  
  - 标题改为「道路 + 多区域地形」；「编辑区域（N）· 多区域」分组从面板底部**上移到模式行下面**，
    任何模式下首屏可见；区域行显示跨度（如 `z1 · 2688 m`）。
  - 「重建区域」改为**保留式重建**，不再清空任何已刷地形：
    - 视野中心落在已有区域内 → 直接切到该区域当活动区域（数据原样不动），提示写明；
    - 视野在区域外 → 按视野 `addArea` 追加一块新区域（`appendRegionInView`），
      老区域连同其中编辑全部保留；要丢某块用区域行上的「删除」。
    - 视野是天空 / 拾不到地表时只提示，不再 `clear()` + 拉回默认场地。
  - 「＋ 按视野添加区域」：视野整块已被某区域盖住时去重 —— 只切换到那块，不叠重复区域
    （`regionCoversView`，按包围盒两边与视野跨度比较）；需要重叠叠层时先把镜头挪开。
  - 新增 `regionSpan / regionAtViewCenter / regionCoversView / appendRegionInView`，
    `addRegionInView` 与 `rebuildArea` 共用追加逻辑。
  
  #### 道路网格加固（`libs/Road.ts` + `libs/road/roadThree.ts`）
  
  - `Road._threePoints`：高程改为「逐个收值 → 前向回填 → 后向回填 → 控制点落点种子 → 0」，
    不再出现「首个顶点采样失败直接落 0」把整条路从海平面拉出斜墙。
  - `RoadThreeLayer.setRoad`：建几何前清洗顶点 —— 单个边线 / 中心线顶点非有限时先退到中心线同高点，
    再用相邻有效顶点对前向 / 后向回填；`computeBoundingSphere()` 结果非有限时直接 `removeRoad`
    返回 `false`，不把坏几何挂进场景（一个 NaN 顶点会让包围球 NaN → three 视锥剔除整条带）。
  - 路面带 mesh 设 `frustumCulled = false`（一条路一个网格，省这次剔除没收益，
    却能在重建 / 视距切换瞬间整条被裁掉时兜住）；顺手把材质注释里的抬升数值改成实际 `0.3 m`。
  - 新增 `tests/roadThree.test.ts` 3 条：NaN 边线清洗、首顶点无效回填、重复 `setRoad`（调宽度）换新网格。
  
  #### 兼容性与验证
  
  - 库侧公开 API（`TerrainEdit` / `Road` / `kit`）签名与语义未改；`setArea` 仍是「替换活动区域」。
  - `npm run typecheck` 通过；`npx vitest run` 32 文件 508 条通过。
  - 主世界实测（`#/tools/roadTerrain`）：土堆模板使中心由 1089.04 → 1127.80 m；
    视野在区域内点「重建区域」→ 区域仍 1 块、高程 1127.80 不变；镜头移到 117.13/36.27 后再点
    → 新增区域 2（活动，z2），区域 1 高程仍 1127.80；被覆盖时点「添加区域」只激活不叠加；
    多区域下真实 UI 画路 + 改路宽 21 m + 滚轮缩小 10 档，路面带全程可见（238 顶点、0 NaN）。
- ### 地形编辑多区域：示例页补上「编辑区域」面板，重建后道路重贴加固
  
  **背景**：M0–M3 只落了多区域 API（`addArea / setActiveRegion / setRegionVisible /
  setRegionZIndex / setStrokeRoute / regionsAt`），「道路+地形」示例页里没有任何区域列表 UI，
  只能 `window.__terrainEdit` 控制台调；而且「重建区域」走的是老 `clear() + setArea` 全清流程。
  本次把多区域真正接到示例页，并加固重建后的道路重贴。
  
  #### 示例页 `src/views/example/tools/road-terrain/index.vue`
  
  - 面板新增「编辑区域（N）」区块：
    - `＋ 按视野添加区域`：复用 `pickViewArea()` 的取景逻辑 → `addArea(center, {size, segments,
      feather, texture, cutSurface, followVisible})`，**追加**一块新区域并切为活动区域（不清旧区）；
    - 区域列表（`listRegions()`）：显示用户名、`zIndex`、显隐状态、活动标记；
      点行切换活动区域（`setActiveRegion` + `setBrush` + `enableBrush`）；
    - 行内按钮：显/隐（`setRegionVisible`）、上移/下移一层（与相邻区域交换 `zIndex`）、删除
      （`removeRegion`，删的是活动区域时自动切到剩下最后一块，全删完回到空态并给出提示）；
    - 笔刷路由三选一：`仅当前区 / 只刷最上层 / 所有命中区`（`setStrokeRoute('active' | 'top' | 'all')`），
      默认 `active`，与旧版单区域行为完全一致。
  - 「重建区域」：**单区域时仍是原来的 `clear() + setArea` 全清语义**（老用户不变）；
    多区域时只 `setArea` 替换当前活动区域，其他区域保留（提示文案会写明）。
  - 高程提供器改为 `terrainEdit.sampleHeight(lng, lat, { fallback: 'none' })`：
    去掉对 `(te as any)._grid` 私有字段与「只在活动格网 bounds 内才算 inside」的依赖，
    多区域下按落点路由到命中区域里 `zIndex` 最高的那块；区域外才退回 `roadHeightCache`。
  - 重建 / 追加 / 删除区域后，除同步 `refreshRoadHeights()` 外再 `followRoadsSoon(400)`、
    `followRoadsSoon(1200)` 两次延时重贴：重建当下 Cesium 瓦片是新视野的粗 LOD，
    等它精化后再把路面按最终地形烘一次，避免路面停在过渡期高度被地面盖住
    （「重建区域后道路线看不见」的成因之一）。
  - `setMode('terrain')` 在区域被删空时不再抛错，退回未涂抹态并提示先建区。
  
  #### 兼容性
  
  - 未改 `setArea / setPolygon / clear` 任何签名与语义；未传多区域选项的老调用行为不变。
  - `TerrainEdit` / `Road` / `kit` 库侧本轮无改动，505 条用例、`typecheck` 照常通过。

### 修复（Fixed）

- ### 多区域地形编辑：编辑区变黑（裁剪洞透出天空）加固
  
  **现象**：多区域下刷完区域 2 后滚轮缩小，整块编辑区变成纯黑带白点。
  逐帧核对确认黑块 = Cesium 裁剪洞裸露出 skyBox 星空 —— **洞还在、three 编辑网格没画出来**；
  且之后放大 / 切模式均不再恢复（状态被永久破坏）。
  
  **根因定位（代码审计 + 主世界状态探针）**：本轮在自动化浏览器里按录屏流程多次重放
  （JS 笔刷 / 真实鼠标拖刷 / 滚轮缩放 / 加道路 + `refreshRoadHeights`），**未能稳定复现黑屏本身**；
  但顺着「永久黑 = 洞在而网格不画」逐条排查，确认了 4 条确定性缺陷（其中 2 条已在主世界实测复现）：
  
  1. **贴图未就绪就藏网格**：`_requestTexture` 成功前 / `_rebuild` 时 `_texturePending` 为真即
     `_surface.visible = false`，而裁剪洞是按掩膜先挖的 —— 洞底既无 Cesium 地形也无 three 块面 → 透空黑斑。
     实测添加区域 2 后主世界确实出现过 `tex=9`（256 占位级）+ 网格被藏期间用户就能落笔挖洞的窗口。
  2. **`_requestTexture` token 失配提前 return 不复位**：`token !== _textureToken` 直接返回，若之后
     没有新请求完成，`_texturePending` 永久为真、网格永久不显示。
  3. **`_upgradeTexture` 并发直接丢弃**：`if (this._upgrading) return` 会把切区 / 补烘发起的升级悄悄跳过；
     token 失配 return 后 `finally` 把 `_upgrading` 复位，**没有人再补起升级**。
     主世界实测复现：添加区域 2 后贴图永久停在 level 9（256 占位级），面板刷出「离散圆点」不升级。
  4. **`_clearMeshes()` 不清理 `this._surface`**：旧网格已被 dispose 并移出场景，`_surface` 仍指向它；
     一旦 `_rebuild()` 中途异常 / 提前返回，后续 `_refreshEditRegion` 在死网格上置 `visible=true`
     看着一切正常，场景里却没有任何可画网格 → 永久黑斑。
  
  **修复**：
  
  1. **网格可见性只交给 `uEditMask`**：删除 `_requestTexture` / `_rebuild` 里所有「贴图未就绪就隐藏网格」的赋值；
     `_refreshEditRegion` 有编辑即 `visible = true`。没刷过的格子 alpha 本来就是 0，不需要靠藏整块网格避免显出矩形。
     贴图没到顶多先用顶点色 / 旧贴图顶几秒，绝不透空。
  2. **贴图请求生命周期**：新增 `_pendingToken`，只有当前生效那路能复位 `_texturePending`；
     失配丢弃时若自己仍是 pending 持有者（新一路没接手 / 切区清过），一并复位。
     切区（`_applyRegionRecord`）、`_resetWorkingState`、`setPolygon`、`clear`、`import`、关贴图时同步清零 pending 与升级请求。
  3. **升级请求排队不丢**：`_upgradeTexture` 改为 `_upgradeReq` 挂起 + 单路 `while` 循环消费（后到覆盖先到），
     每步前校验 token；`_upgrading` 期间再来的请求不再被吞。主世界复测：添加区域 2 后 12 → 17 自动升完。
  4. **`_clearMeshes` 把 `_surface` / `_root` 一并置 null**；`_rebuild` 拆为兜底层 + `_rebuildCore`，
     失败或 `indices` 为空时撤掉裁剪洞（`_clearTerrainClip`），不再留下「洞在网格无」的状态。
  5. **不变量护栏**：`_syncTerrainClip` 中活动网格不在（`_surface`/`_root` 空）时，活动区域的环不参与裁剪
     （宁可不挖洞，也不留透空的洞）；编辑网格 `frustumCulled = false`（高度场 / 掩膜持续变化，避免解析包围球
     失准把网格整块剔掉）。静态视图环不受影响。
  6. 单测 `tests/terrainRender.test.ts` 增 1 条：活动网格不在时不为活动区域单独挖洞；测试夹具补 `_surface` / `_root` 桩。新增前共 509 条，现 **510 条全过**，`vue-tsc --noEmit` 通过。
- ### 多区域地形编辑：第三轮回测（道路缩放消失 / 切区发绿 / 只读区裙边）
  
  
  **本轮改动**：
  
  1. **道路缩放后消失（`roadThree.setRoad`）**
     - 根因：缩放停稳 → `camera.moveEnd` → 演示页 `scheduleRoadResample` 600ms 后 `applyTerrainBindings → setHeightProvider → _renderRoad → setRoad`，
       每次都会「新建网格 → 删旧网格 → dispose 旧材质」。three 释放 program 后再请求同一 program key（同规格 MeshBasicMaterial），
       在融合渲染器里偶发拿到已释放的程序：网格在场景里、包围球/材质参数都对，但一个像素都不画；
       换材质（不同 program）就能显示，再缩放回到原规格又消失 —— 与用户描述完全吻合。
     - 修复：同一 id 再次 `setRoad` 时**原地替换几何属性**（position / uv / index / boundingSphere），网格对象保留；
       材质只有当颜色 / 透明度 / 贴图 / repeat / uv 规格变化时才重建，否则原样复用；不再每轮重采样 dispose 材质。
       新几何无效时保留旧几何继续画（不清空道路）。
     - 测试：`tests/roadThree.test.ts` 第 3 条改为断言「同网格、同材质、几何换成新宽度」，保留顶点清洗两条。
  2. **切换活动区域发绿发糊（`_requestTexture`）**
     - `fastPreset` 由 `256 / 1 张 / 20m/px` 改为 `512 / 4 张 / 8m/px`（旧档放大后就是一片发绿的糊块）。
     - 若当前区域在 `_viewBakes` 里已有同 bounds 的烘焙结果（刚从只读切回活跃 / 重复激活），直接套用它，不再从占位档重来，高清升级仍在后台继续。
  3. **只读区域裙边（`_buildStaticView`）**
     - 只读视图不再挂灰褐色土墙裙边（`skirt = null`），`_buildStaticSkirt` 实现保留待需要时启用。活动区域裙边逻辑不变。
- ### 多区域地形编辑：第四轮（多区域贴图糊/发灰 + 道路远景消失）
  
  
  **根因（与用户猜测对照）**：不是把多个区域烘成一张贴图。每个区域有独立格网、独立 canvas 与独立 `CanvasTexture`
  （只读视图 `_applyStaticViewTexture` 每块一张；活动区域 `_requestTexture` 只烘当前活动格网）。
  真正共享的是**全局预算与名额**：
  1. `STATIC_VIEW_PIXEL_BUDGET = 8M` 像素（只够 2 张 2048²）：第 3、4 块只读视图进来时 `remain < 256²` 直接 `return`，**不再烘焙** → 退回顶点色 = 纯灰块；旧视图在切区重建时同样抢不到预算 → 连前两块也发灰。
  2. `STATIC_VIEW_TEXTURE_BUDGET = 4` 名额 + 切区后旧活动区域的贴图不在 `_viewBakes`（只缓存只读烘焙），每次切区都要重烘 → 更容易撞限流/预算。
  3. `_requestTexture` 占位档只试一次，新区域并发烘图时撞限流就永久停在顶点色。
  
  **修复**：
  - `STATIC_VIEW_TEXTURE_BUDGET 4 → 8`；`STATIC_VIEW_PIXEL_BUDGET 8M → 64M`（约 16 张 2048²）。
  - `_bakeStaticViewTexture`：预算见底也至少降到 `512` 兜底档烘，**绝不跳过**（去掉 `remain < 256*256 return`）。
  - `_requestTexture` 占位档失败重试 1 次（间隔 800ms，仍校验 token）；此前已加的「命中 `_viewBakes` 同 bounds 直接复用、后台继续升清」保留。
  - **道路远景消失**（`roadThree.ts`）：12 m 宽的路在十多公里外只剩 0.3~0.8 px，光栅化直接丢片元 → 手柄在、路口带没。
    `setRoad` 为每个顶点增加 `aCenter`（中心线点），`MeshBasicMaterial.onBeforeCompile` 在顶点着色器里按深度把
    「中心→顶点」的横向偏移撑到至少 `uMinHalfPx = 1.2` 像素（总线宽 ≥ ~2.4px），近处不变；`onBeforeRender` 每帧写入当前 drawingBufferHeight。
    几何更新改为原地更新（上一轮）保持不变。
- fix(terrain-edit, road-terrain): 第 5 轮多区域回归——灰块 / 区域消失 / 道路飘三修复
  
  - 变灰（加 3~4 个区域后旧区域变灰/无贴图）：`_pumpStaticBakes` 串行队列被单区域三档渐进烘焙（每档 180s×2 重试）堵死，后续区域永远排不上快档；且队列超预算直接放弃排队（永久灰块）。改为：队列只等快档（512/4 瓦、10s 超时）；中/高清移出队列走独立后台串行升级链 `_staticUpgradeChain`（`_upgradeStaticViewTexture`，1024/24 瓦 + cap 320 瓦）；取消 `STATIC_VIEW_TEXTURE_BUDGET` 放弃门槛（显存仍由 `STATIC_VIEW_PIXEL_BUDGET` 降档兜底）；高清 maxTiles 900→320；升档复用旧纹理对象（`tex.image=canvas`，不换材质减 program churn）并加坏图兜底 onBeforeCompile（map_fragment 后 `diffuseColor.a<0.02` 退回土色 `vec3(0.42,0.39,0.34)`，防黑洞/透星空复发）。
  - 加第二个区域后第一个区域"不见了"：`_collectStaticClipRings` 准入误要求"已带 material.map 才挖洞"，贴图排队窗口内挖不了洞，用户刷的坑被恢复的 Cesium 原地形盖住。改为"网格在场（mesh.parent）且 visible 即挖洞"，顶点色块+掩膜 alpha 兜住洞口；tests/terrainRender.test.ts 不变量同步改写（没贴图也参与挖洞，网格摘除才不参与）。
  - 道路飘（不贴编辑后地表/缓存不作废）：① `_emitSurfaceChange` 单区域分支 bounds 原固定取活动区域 `this._grid.bounds`，路由刷改非活动区域时事件 bounds 错误 → demo 按 bounds 作废缓存/refreshSurface 均漏掉目标路（实测 882 顶点 0 变化）。改为取实际被改区域 `this._regions.get(regionIds[0]).grid.bounds`（实测 749/882 顶点跟随下挖）。② demo LEFT_UP 处理器先注册先触发，抢在 TerrainEdit 收笔（`_finishStroke`→surfacechange）之前用旧缓存重贴：`refreshRoadHeights` 延后 `setTimeout 0`；surfacechange 处理器作废缓存后调 `kit.road.refreshSurface({bounds})`（120ms 合并）。③ heightProvider 返回值加 `surfaceLift=0.35m`（缓存存裸值），防近景路面被地形深度互咬成虚线。
- # 多区域地形编辑第六轮：黑斑贴图与道路 0 像素根因修复
  
  ## fix(terrain): 编辑区「黑斑」根因 —— 降级黑瓦片漏检 + 无贴图质检 + 失败不重试
  
  - `terrainTexture.ts` `isBlankTile`：阈值从「16 像素 RGB 总和 < 24」收紧为「平均每像素 RGB 和 < 24」。
    旧阈值连 (2,2,0) 级别的限流降级瓦片都拦不住，它们被当真图拼进画布，编辑区整块发黑
    （实测黑图平均亮度 18~38，真影像瓦片 100+）。画不出 / 读不回像素（跨域污染）的瓦片
    由「当作真图」改为「当作黑图跳过」，避免一张瓦污染整张贴图。
  - `TerrainEdit._bakeCanvasUsable`（新增）：烘焙画布平均亮度质检（< 48/像素按失败处理），
    快档与升档的 `usable()` 双双接入。黑图拼图一律拒收，宁可退回顶点色 / 旧档也绝不落地。
  - 快档烘焙失败自动退避重排（4s 起步、上限 30s、至多 4 次，成功即清零）：
    旧实现失败后不重试，区域永远停在顶点色 —— 用户看到的「灰块」。
  - 静态视图贴图材质 `customProgramCacheKey` 唯一化：onBeforeCompile 默认按 toString 参与
    program key，多区域材质共用一个 program，任一 dispose 会 `releaseStatesOfProgram`
    连坐删掉别的区域 VAO（融合模式下表现为编辑块间歇性不渲 / 黑斑）。
  
  实测（重载后 3 区流程：画路 + 刷区域 1 + 加区 2/3 各刷）：两块静态视图贴图 2048² 落地，
  平均亮度 191 / 241（修复前同场景 18~38），无黑斑、无灰块。
  
  ## fix(road): 路面整条 0 像素 / 缩放消失根因 —— VAO/EBO 绑定错配
  
  - 道路与绘制预览带几何**非索引化**（`expandByIndices` 展开三角流，走 drawArrays）：
    `glDrawElements: Must have element array buffer bound` 是 drawElements 依赖 VAO 内
    element array buffer 绑定、而融合渲染器与 Cesium 共用 GL 上下文导致绑定错位的
    间歇性故障（历史「面渲 0 像素 / 线框可见 / 换素材质又显示」同源）。drawArrays 无此依赖。
  - 道路钩子材质 `customProgramCacheKey` 唯一化，隔离 program / VAO 生命周期。
  - 保持上轮修复：clip-space NDC 最小屏幕宽度（斜视不缩成虚线）、logdepth 深度偏置
    `uDepthBias`（对数深度下 polygonOffset 无效，凹谷弦高吞带）、非对称 clampEdge
    （上坡边不压进山体）。
  
  实测（全视口 mesh.visible 显/隐差分，阈值 12）：顶视 3km = 1029px、斜视 8km = 144px
  （修复前 46px 断续虚线）、远视 26km = 61px 全程可见；页面日志**无 EBO 错误**。
  
  ## tests
  
  - `roadThree.test.ts`：断言适配非索引顶点流（每段 6 顶点；路宽取 v0/v2 间距）。
    `npx vue-tsc --noEmit` 0 错，`npx vitest run` 32 文件 511 条全绿。
- ### 多区域地形编辑：贴图黑/绿/灰板、画路取点漂移的根因修复（含多区域与导入导出实测）
  
  **修复**
  
  1. **裁剪洞透出天空（纯黑星点多边形）+ Console 刷屏 `GL_INVALID_OPERATION: glDrawElements: Must have element array buffer bound`**
     - `ThreeScene._restoreCesiumState()` 每帧末未解绑 three 的 VAO，Cesium 后续 `bindBuffer(ELEMENT_ARRAY_BUFFER)` 写坏 three VAO 的 EBO；已在开头加 `gl.bindVertexArray(null)`。
  2. **贴图发灰 / 发绿 / 发糊 / 整块只有灰绿底（`terrainTexture.ts`、`TerrainEdit.ts`）**
     - 瓦片下载超时与整体预算：单张超时 5s → 10s，整体预算可配（快档 16s、高清 60s），共享 cursor（此前误放 worker 内部导致 8 倍请求打成 429），补漏 3 轮；整层放弃阈值 `ok==0 && bad>=2` → `>=6`，避免限流时首批超时就把整层杀掉、整张作废、区域永久停在顶点色。
     - 注记层（天地图 `cia_w`）大部分瓦片全透明：`tileKind()` 区分 `ok/empty/black`；全透明按合法瓦片，底图层一张都取不到整张作废，注记层取不到则整层跳过。
     - 黑瓦片阈值 RGB 均值和 30 → 12（暗色林地 (22,30,7) 不再被误杀）；5 点探针多数黑才降级；整层黑瓦片占比 >12% 自动降一级重烘。
     - 增加空白底色 `#6b6f5f` 占比检测（>50% 判失败重试），杜绝页面初始化只抓到注记层时把灰板贴到地形上；快档失败退避重试最多 8 次。
  3. **各档位对齐屏幕清晰度**：活动区快档 2048 / ≤220 张 / 0.45mpp；高清 4096 / 0.26mpp；缺瓦 >8~15% 不贴，保留上一档。
  4. **贴图原地替换**：`_applySurfaceTexture` 只换 `material.map`/UV，不销毁重建 program（避免融合渲染下重建后网格不渲染）。
  5. **画路取点漂移**：`pickSurface()` 命中编辑块时高度直接用射线交点高度，不再二次投影后退回 `globe.pick` 命中被裁掉的原地形；`terrainPick.ts` 扫描步数 96 → 384；demo `pickSurfaceAt` 直接采用命中点。
  
  **浏览器实测（`#/tools/roadTerrain`，本地 dev）**
  
  - 同一页面连续追加 3 个区域（区域1 基坑 2400m、区域2 土堆 3011m、区域3 平台 3011m）：
    - 三个区域快档均在约 6~30s 内贴图成功：`tiles/missing` 分别为 286/2、338/0、364/0；随后高清升档：区域1 level17 1048/10、区域2 level17 1300/0，贴图内容与周围 Bing 影像同色同源；全程无 `GL_INVALID_OPERATION/glDrawElements` 告警（warn/error 仅剩 Canvas2D willReadFrequently 性能提示）。
  - 导入导出实测：`terrainEdit.exportAll()` 输出 `version:2`、activeId `region-3`、3 个区域，含 grid.base/current 高度场（JSON 约 831KB）；删除 region-2/3 后用 `terrainEdit.importData(json字符串)` 导入：3 个区域全部恢复，id/name/zIndex/polygon/visible 一致，base 与 current 高度场哈希逐区完全一致，活动区恢复为 region-3，导入后三区贴图重新烘焙成功（364/0、1048/10、1300/0）。
  - 画路取点：在区域3 当前视角均布 25 个屏幕点调用 `pickSurfaceAt`，落点投回屏幕误差最大值 0px，600ms 后重复拾取最大漂移 0m，无空命中。
- ### 多区域地形编辑：回测 4 图反馈修复（贴图糊 / 道路缩放消失 / 只读区黑洞）
  
  **修复清单**：
  
  1. **只读区裁剪准入（不变量：洞底下必须是贴了图、挂在场景里的网格）**
     - `_collectStaticClipRings`：要求 `mesh.parent && mesh.visible && mesh.material.map` 才输出裁剪环；
       未贴图 / 已摘除的只读区保留原地形，不再挖洞。
     - `_applyStaticViewTexture` 末尾调用 `_syncTerrainClip()`，贴图落地后立即补挖该区洞；
       新增 `material.needsUpdate = true`（共享无贴图材质切到独立带贴图材质需要重编译）。
     - `_buildStaticView`：只读网格 `frustumCulled = false`；`_syncStaticViews`：`root.visible = true` 自愈。
  2. **贴图清晰度（限流下也能升到全清）**
     - `_upgradeTexture`：每个预设最多 3 次尝试（退避 0.8 s / 1.6 s），单次 180 s 超时；
       缺瓦片比 > 8% 结果视为失败重试；同层级但缺口更少的结果也允许替换。
     - `_requestTexture`：高清预设 `maxSize 3072 → 4096`、`maxTiles 900 → 1400`。
     - `_bakeStaticViewTexture`：由「512 → cap」两档改为 **512 → 1024 → cap 三档渐进**，
       每档失败重试 1 次、`usable` 门槛（缺瓦片 ≤ 20% 才应用，避免把画布灰绿底色拼成暗斑）；
       高清 `maxTiles 120 → 900`（2400 m 区域可到 level 17 / 784 张），并校验 view 身份（防套到已重建的新视图）。
  3. **路面绘制顺序**：`roadThree.setRoad` 的 `mesh.renderOrder: 2 → 300`。
- ### 道路绘制后卡死（改路宽整页冻结）：长折线隔点采样 + 示例高程缓存生效 + 滑块合并
  
  **修复**：
  
  1. `libs/Road.ts`：新增 `ROAD_HEIGHT_SAMPLE_BUDGET = 200`。`_positionsFromLngLat` 在顶点数超过预算时
     改为**隔点取样 + 中间顶点沿程线性插值**（`stride = ceil(n / 200)`；stride = 1 时与旧版逐点取样
     完全一致，短道路行为不变）。几何顶点密度不变，高程采样次数封顶。
  2. `示例页 index.vue`：
     - heightProvider 改为**缓存优先**：命中直接返回；未命中先 `sampleHeight(..., { fallback: 'none' })`，
       区域外才 `nativeHeight()`，取到即写缓存；缓存超 12 万条整体清空（护栏）。
     - 订阅 `terrainEdit.on('surfacechange')`：按 `bounds`（外扩 0.002°）精确作废受影响区域的缓存，
       无 bounds 事件（清空 / 导入）整表清空；`beforeUnmount` 取消订阅。
     - 路宽 / 抬高滑块改为**停手 120 ms 合并一次**（`scheduleRoadParamApply`），拖动过程中不再逐格重渲染。
  3. 新增测试：`tests/road.test.ts` 增加「超过采样预算的长折线走插值：采样次数封顶、高程仍跟随地形」。
  
  **实测（主世界 `#/tools/roadTerrain`，4 点 5813 m 路）**：
  
  | 项目 | 修复前 | 修复后 |
  | --- | --- | --- |
  | 首次创建 `_renderRoad` | 3488 ms | 1311 ms |
  | `setWidth` 单次 | 2044–3543 ms | 623–777 ms |
  | 连续 15 档改宽 | 29081 ms | 7198 ms |
  | 25 步滑块拖拽（30 ms/步，rAF 心跳） | — | 整段仅 1 帧 > 100 ms（最大 536 ms），最终宽度正确应用 |
  
  - 采样精度核对（同路由 1021 个逐点真值）：stride=3（16 m）p90 0.82 m / p99 2.22 m；
    stride=6（33 m，预算 200）p50 0.53 m / p90 2.22 m / p99 5.5 m —— 与地形网格自身 15~30 m 分辨率同量级。

## 1.12.0 - 2026-12-15

### 新增 / 变更（Added / Changed）

- `threeJs.renderer`：新增只读访问器，并把 `initThree()` 返回的 `renderer` 从 `any` 收窄为结构化类型。
  
  - `kit.threeJs.renderer` 在 `initThree()` 之后即可拿到 three 的 `WebGLRenderer`，之前为 `null`；
    之前只有 `kit.threeJs._three.renderer` 这种私有写法，或者必须接住 `initThree()` 的返回值；
  - 新增 `ThreeRenderer` 类型：声明 `info` / `capabilities` / `getContext()` / `domElement` /
    `getDrawingBufferSize()` / `setViewport()` 等常用成员，其余成员走索引签名兜底。
    `threeObj.renderer` 与 `ThreeJsInstance.renderer` 都改用该类型，`any` 只留在确实无法约束的地方；
  - `initThree()` 改为先建 camera / renderer，再一次性组装 `_three`，不再出现「renderer、camera
    为 null 的半个对象」；
  - `guides/cesium-three-fusion.*`（中英）补充单上下文下 renderer 的可用 / 禁用清单：
    `info`、`capabilities`、`readRenderTargetPixels()` 可以读；`setSize`、`setPixelRatio`、
    `setAnimationLoop`、`render()`、`dispose()` 不要调。

### 修复（Fixed）

- fix(road): 路面与预览面材质补 `forceSinglePass: true`
  
  路面（`roadThree.ts` 的 surface）和画路时的预览面都是「带索引 + 透明 + `DoubleSide`」，
  three 会把这种材质拆成「背面 + 正面」两遍绘制，两遍的 `flippedSided` 参数不同 → 两个 program →
  `bindingStates` 为同一个 geometry 缓存两个 VAO，每帧白付一次 draw call。融合模式下「同一 geometry
  多个 VAO」还会放大「three 认为的当前 VAO 与 GL 实际绑定不一致」这类状态错配的面（参照地形地表
  的 `glDrawElements: Must have element array buffer bound`）。
  
  补上 `forceSinglePass: true` 后双面只画一遍，外观不变，draw call 减半，与地形地表 / 水面 /
  笔刷圆盘的既有做法保持一致。

## 1.11.0 - 2026-12-14

### 新增 / 变更（Added / Changed）

- 地形编辑：拖动卡顿优化 + 新增「残壁清理」，收笔自动抹平下沉 / 整平留下的半圆薄壁
  
  - 编辑掩膜改增量：`buildEditMask` 新增 `dirty` 参数，只扫本帧改动过的矩形，历史「已刷动格」记在 `reuse.moved` 里；洞环追踪（`traceMaskRings`）也只在编辑区内扫描。600 段格网上掩膜重建从 ~29ms 降到 ~7ms（同一台机器实测 9.8ms → 7.3ms，全量路径也因为环形扫描范围收窄降到 9.8ms）。
  - 掩膜刷新去掉一次多余的 36 万 float 拷贝（`alpha.set`）。
  - 包围球改增量：只扫本帧改动过的矩形并并入上次极值，不再每次回写都全格网扫一遍。
  - 原地形裁剪限流 200ms（收笔补一次准的），签名从拼 `toFixed` 字符串换成整数散列。
  - 涂抹期间挡下整块重建（后台高清贴图到货会触发），收笔后延迟 120ms 补做，避免拖到一半整页定住。
  - 整平的过渡带改以「当前地面」为基准朝目标收敛：重复整平会把前几笔留下的半坡逐渐吃掉（实测 3 笔后残脊顶点 20 → 6、最高 14.3m → 7.0m）。
  - 新增 `relaxThinRidges()` 与 `TerrainEdit` 选项 `ridgeCleanup`（默认开）：收笔时把「两侧都更低、且被编辑过」的薄脊按安息角并进高地，实测把残脊从 12 个清到 0，平台标高与真正的坑壁都不动。
  - 示例页新增「残壁清理」开关。

### 修复（Fixed）

- 地形编辑：修掉「笔刷失效 / 黑斑穿孔」——掩膜与真实高差、落笔范围、编辑区亮度三处对齐
  
  - `terrainEditMask.buildEditMask`：增量路径先清掉 `dirty` 矩形内「已刷动」的 `moved` 记录再重扫。早先遇到已标记的格就跳过，整平回填 / 抬升抵消 / 收笔残壁清理把高度退回 `base` 之后，格子永远算「刷过」——块面照旧不透明、地形照旧挖洞，屏幕上就是一块不该存在的黑斑 / 穿孔。
  - `TerrainEdit.endStroke`：收笔补一次**全量**掩膜重算（`_updateSurface` 结束时 `_pendingRect` 已清空，再刷一次即全量）。增量扫描只覆盖本笔的落笔矩形，掩膜与真实高差之间可能留几格漂移，跨笔累积就是黑斑，收笔对齐一次即可消除。
  - 新增 `_isBrushablePoint()`：按格网 `inside` 判定落点是否在可编辑区内。`LEFT_DOWN` 与 `strokeAt()` 都先过这一道，落在块外 / 羽化带 / 多边形之外不再发空笔（以前会照发一笔但 `applyBrush` 一格都写不进，表现就是「圈跟着鼠标、按下去毫无反应」）。
  - 笔刷光标反馈：落点刷不动时圆环变成红色（`0xff6b6b`）并去掉圆盘填充，可编辑区边界一眼可见。
  - 着色器新增编辑区亮度兜底：挂在 `#include <color_fragment>` **之后**（顶点色就是这一步乘进来的，挂在 `map_fragment` 之后的兜底管不到它），按 `vMoved` 只作用于真被搬动过的格子，把结果亮度抬到 0.055 以上；岩土断面的地色本身另有一层 `rock` 亮度下限。深挖 / 陡壁不再压成纯黑斑。
  - 持续加深不再被手抖锁死：MOUSE_MOVE 只在累计位移超过 `MOVE_DRAG_PX` 时才刷新 `_lastMoveAt`（原先 `MOVE_IDLE_PX = 1` 时，按住不动的手抖每帧都在 1~2px，帧帧刷新，`SPRAY_IDLE` 永远等不到，表现就是「按住不放根本不加深」）。

## 1.10.5 - 2026-12-11

### 新增 / 变更（Added / Changed）

- 地形编辑：`mode: 'lower'`（下沉）改成**等宽平底挖方** —— 笔刷圆内整片压到坑底、半径恒为 R，按住左键每拍再降一级、直径不变，坑底永远是水平面。
  
  前面两版都不对，一版是「滑向目标标高的锥面」，一版是「台阶带向内收」，共同毛病是**平底越挖越小**、斜看像从地里冒出来的柱子/圆锥。实测剖面（半径 54 m、落差 3 m、按住 1/6/20 拍）：
  
  | 拍数 | 坑底 | 深度 | 平底半径 |
  | --- | --- | --- | --- |
  | 1 | 996 m | 4 m | 49 m |
  | 6 | 981 m | 19 m | 49 m |
  | 20 | 939 m | 61 m | 49 m |
  
  平底半径三档完全一样（49 m = 半径 − 一格半收边），深度随拍数线性增长，坑壁 ~84°，坑底极差 < 1 cm。
  
  改动要点：
  
  - `applyBrush()` 下沉分支重写成两句：`shaped = base + (aim - base) * w`，`aim` 就是目标标高、`w = 1` 是坑底、`w = 0` 是没动过的地面，收边只留一格半（`max(cellSpan, step*1.5)`）。删掉 `benchTreadWidth()` / `maxBenchSteps()` / `SINK_FLOOR_KEEP` 与整套「吸附到台阶格」的量化。
  - 去掉 `strokeAt()` 里「平底至少剩 30% 半径」的深度封顶：按住会一直加深，不再出现按到一半突然不动。
  - `TerrainBrushImpact.floor` 语义变为「本笔的坑底标高」= 目标标高；`steps` = 本笔累计级数（按笔心原地形算）。
  - 块面材质 `_makeSurfaceMaterial()` 打开 `depthTest`（原来关着）：DoubleSide 的一整块网格关掉深度测试后只能按索引顺序互相覆盖，坑的远处内壁会糊到坑底和坑口上，那就是「中间凸出来 / 往外冒的圆柱」的直接来源。原注释里担心的「坑里横一道暗带」是 `globe.clippingPolygons` 没挖准时原地形残片遮挡，应修挖洞而不是关深度测试。
  - 新增 `tests/terrainBrush.test.ts` 的「笔刷硬边界」用例：`lower/raise/level/smooth` × 半径 30/60/120，在起伏坡面 + 默认棱角噪声下连刷 6 笔，断言**半径之外 0 个顶点被改动**（最大改动量必须为 0）；另有「拖动轨迹 25 笔」「随机参数 60 笔」两条，同样要求圈外位移为 0。
  - `applyBrush()` 增加 `hardRadius` 硬上界：循环入口 `dist > hardRadius` 直接跳过，`outerK` 再夹一次（棱角噪声只能往里掰），抬升的塌方坡 `talusDist` 也夹在 `hardRadius` 内。以后改 `scale` 公式也不会漏到圈外。
  - 抬升（`raise`）仍是整平剖面 + 安息角塌方坡，整平（`level`）/ 平滑（`smooth`）行为不变。
  
  ## 按住的手感：不动才加深，拖动只刷平
  
  - **按着不动**：定时器（140ms 一拍）每拍再降 / 升一级 —— 同一点持续加深，松开即停。
  - **按着拖动**：一旦离按下点超过 8 屏幕像素（`MOVE_DRAG_PX`），本笔立刻**冻结**加深，整条轨迹的所有落笔共用同一个 `_strokeTarget` —— 拖出来是一条同深度的平底沟 / 平台。
  - 以前拖动时只要手停一下（>250ms）定时器就补一拍，一路拖一路加深，拖完就是一个越拖越深的塌陷坑；现在按整笔锁死，要再深一层请松开重按（新的一笔重新从一级开始）。
  - 判据取「离按下点的位移」而不是帧间位移：按住不动时手会飘一两像素，帧间判据会把「没动」误锁成「在拖」，加深彻底没反应。

### 修复（Fixed）

- 地形编辑：**整平之后平台看着还跟着原地形起伏** —— 压平是对的，错在压平之后又被贴了一层按「搬动量」算的明暗和岩土。
  
  用示例页的实参（14 m 笔刷、900 m ÷ 600 段 ≈ 1.6 m 格网、斜坡 + 3 m 起伏）跑 `applyBrush` 的探针：0.8R 内高差 0.07 m，几何上内核已经是**一个标高**。所以问题不在高度场，而在 CPU/GPU 两端都拿「这一格被搬动了多少米」（`moved`）当强度用 —— 而平台的各顶点搬动量恰好就是原地形的高低图（原地形越高、削掉的越多），等于给平平台印了一张原地形的浮雕：
  
  - `_bakeShading()`：去掉 `shade *= 1 + min(1, moved/6) * 0.3 * sunDot`。顶点明暗现在只由**当前这个面的法线**决定，水平平台 `ndl = 1` → 亮度恒为 1.0，与没编辑过的平地同色；明暗只出现在立面上。
  - `_bakeShading()`：开挖岩土量里的 `deep = (moved - 60) / 160` 乘上坡度门槛（约 24° 起、44° 满）。早先只要「比原地形低 60 m 以上」就够格刷成程序化岩土，于是几十米深的水平坑底被整片铺上岩石噪声 —— 一块绝对水平的平台看起来仍然坑坑洼洼。现在岩土断只出现在陡壁，平台恒为 0、保留影像。
  - 块面材质：`diffuseColor.rgb *= mix(1.0, 0.92, smoothstep(0.12, 0.8, vMoved))` 收成 `mix(1.0, 0.93, smoothstep(0.0, 0.18, vMoved))`，即挖填量 2 m → 3 m 就饱和。原来 2.7 m → 6.8 m 的长渐变把原地形高低当明暗重新画了一遍（8% 的「浮雕」），浅挖平台上尤其明显；现在只表达「这块动过」，动过 3 m 以上整片同一明度。
  - 新增用例「小笔刷（14 m）+ 细格网：圈的整个内核压到同一标高，原地形起伏一点不剩」，锁住真机尺度下 `level` 的平平台与圈外零位移。

- 地形编辑：修复整平（`level`）笔刷两个缺陷 —— *越刷越不平* 和 *平台外沿一圈竖刺、笔迹成星形*。
  - **越刷越不平（侵蚀）**：方向钳制拿「这一笔开始时的高度」当参考系，平台格子 `ref === aim` 走「只准往下」的分支，而弱笔画（`w < 1`）的 `shaped` 锚在**原地形**上 —— 抬笔再落的第二笔就把已整平的平台一格格拉回原地形，反复刷只会更不平。改成「只有这一笔的最终形状**离目标标高更近**才允许动」：`shaped` 恒落在「原地形 → 目标标高」线段上，到目标的距离随 `w` 单调递减，等价于强笔画说了算、弱笔画不许回推，反复落笔幂等。探针（10 m 笔刷、2 m/m 斜坡、隔 6 m 再按一笔）：核心回退从 **8/57 个顶点、最大 8.08 m** 降到 **0**。
  - **平台外沿竖刺 / 星形笔迹**：棱角噪声原来按 `outerR * scale` 缩放**整个轮廓**（含平台边界），同一圈上相邻两格一格还在平台上（`w = 1`）、一格已滑进过渡带（`w < 1`），两边高差正好是 `(1-w) × 落差`（实测 0.8R 内 18.9 m）—— 陡坡上平台外沿就是一圈高低交错的竖刺，笔刷落地也成了带扇形三角的星形。现在核心圈钉死在 `coreR`，噪声只掰最外那条收边，带宽再夹「至少一格半」，同一半径上的 `w` 不再随角度跳变。
  - 过渡带宽度改为按**圈内真实落差**摊成 55° 坡（`LEVEL_WALL_DEG`），夹「一格半 ~ 0.2 倍半径」：比一格半还窄，网格表达不出坡（一格吃掉全部落差）；比 0.2R 宽，硬度 0.9 的平台核心就被吃掉（0.8R 内必须是同一个标高，用例锁死）。下限刻意不走 `clamp()` —— 粗格网上下限会倒挂，`clamp` 先卡下限会把核心圈算成负数。
  - 新增两条回归用例：「抬笔再落笔：第二笔的弱笔画不许把已整平的平台拉回原地形」（旧实现下有顶点被拉低）、「棱角噪声不许把平台边缘抖出高差：roughness 0.28 下 0.8R 仍是同一个标高」（旧实现下 18.9 m）。
- 修复 `followVisible` 模式下整块地形被抬到空中、陡坡下沉拉出漏斗，以及涂抹 / 缩放卡死的问题。
  
  - `followVisible` 不再用 `globe.getHeight()` 改块面高度。粗 LOD / 掠射视角下它与精确基准面能差几十到几百米，整块贴合曾把刷出来的坑抬成悬空台地，或把笔迹在陡坡上拉成柱状漏斗；现在刷过的地方保持「挖多深就是多深」的绝对高程，未刷格子仍由 `sampleHeight()` 按可见地形返回高度。
  - 透明块面的拾取改为沿射线对渲染高度场直接求交，不再每次 `pointermove` / 重建取样都走昂贵的 `globe.pick()`；射线行进步数封顶（最多 96 次粗采样），交点精度仍由二分保证。
  - 区域模式缝合量归零后跳过法线 / 贴图 UV / 等高线的全格网重算，旋转缩放不再被重复计算拖慢。
  - 示例页的道路高程改为缓存复用：编辑区外的点不再随镜头 LOD 逐点重取，避免旧路飘起与缩放时几千次同步采样卡顿。
- 地形编辑：`setArea()` 新增 `followVisible` 选项（默认关闭），开启后 `sampleHeight()`、`pickSurface()` 与块面位置都改为跟随「屏幕上看到的那层地形」。
  
  - `sampleHeight()` 在掩膜透明（没刷过）的格子上返回当前渲染地形高度，半透明过渡带按掩膜比例插值；`pickSurface()` 命中透明块面时不当作命中，落回真实地形 —— 修「区域重建到别处后画出来的道路一直飘在空中」「鼠标和落点严重偏移」。
  - 新增 `_fitVisibleSurface()`：相机停稳后按当前 LOD 把整块贴合到可见地形，修「基准采得偏粗、整块悬在空中」。修正量只由 `base` 推算，挖填的增量原样保留在可见地形之上；整体偏差小于 3 m 时不修正，避免正常视角下整块随 LOD 抖动。
  
  默认关闭，纯地形编辑场景（要绝对高程、挖多深就是多深）行为不变。

## 1.10.4 - 2026-12-09

### 修复（Fixed）

- 修复地形编辑后陡壁上仍出现竖向条纹、与周围影像无法融合的问题。
  
  - 陡壁按平面经纬度 UV 采俯视影像时，墙高方向坐标几乎不变，同一列像素会被拉满整面墙形成竖条；原先接管陡壁的着色层还要求顶点「被笔刷动过」，编辑块与真实地形的接缝立面动量为 0，整段被跳过，竖条影像直接露出来。
  - 陡壁接管现在只按真实坡度判定，覆盖接缝立面；陡壁与开挖过渡带的取色统一改用与片元位置无关的区域平均色（固定采样点 + 深 LOD），从根上不再带竖向条纹，同时保留地域土色。
  - 补充着色器声明测试，防止取色改回按平面 UV 采样、或门控改回依赖顶点动量。
- 修复整平刷在坡地上压不平的问题，并降低地形编辑拖拽卡顿。
  
  - 整平模式的过渡带不再按原地形落差展开，0.9 硬度的平整核心不会被吃掉；目标高程高于地形时低处也能填到平台，不再被防悬空的限高跳过。
  - 拖拽期间顶点位置逐帧回写，但编辑掩膜按 90ms 节拍重算、等高线按 260ms 重算并只扫描编辑区；掩膜距离变换也限制在笔迹附近，并复用缓冲，减少主线程占用和 GC。
  - 补充整平（陡坡 / 目标低于或高于地形）、等高线局部扫描、掩膜缓冲复用的单测。

## 1.10.3 - 2026-12-09

### 修复（Fixed）

- 修复道路控制点编辑后切线与弧度被重置的问题
  
  - 拖动中间控制球时只更新坐标，保留用户已调好的 `tangent` 与 `curve`，道路不再回退到默认走向
  - `translatePoints` / `rotatePoints` 同步保留控制点属性，旋转道路时切线按相同角度旋转
  - 新增纯函数 `setPointPosition`，统一「只改位置」的控制点写入路径

## 1.10.2 - 2026-12-09

### 修复（Fixed）

- 修复地形编辑笔刷拖拽卡顿：同一帧内多次笔触合并为一次表面刷新；拖拽期只回写顶点位置与编辑掩膜，法线重算与明暗烘焙延迟到收笔后批量补算。
  
  - **帧合并**：`strokeAt` 不再单笔同步跑全量 `_updateSurface()`，改为标记 `_surfaceDirty`，由逐帧回调在本帧合并执行一次；一笔轨迹上的多个落笔不再各算一遍。
  - **拖拽减负**：拖动中只做 `_updateSurfacePositions()` + `_refreshEditRegion()`；`computeVertexNormals`（实测约 72ms）与 `_bakeShading`（实测约 18ms）挂起，收笔（`endStroke`）后统一补一次，停顿期间也不反复全量重算。
  - **资源清理**：`dispose` 摘掉挂起的补算定时器；收笔即取消尚未触发的延迟补算，避免收笔后又跳变。
  
  ### 验收（无头环境，格网 601×601 = 361,201 顶点）
  
  | 阶段 | 法线重算 | 明暗烘焙 | 刷新次数 |
  | --- | --- | --- | --- |
  | 拖拽段（连续 20 笔 + 泵帧） | 0 次 | 0 次 | 合并为 1 次轻量刷新 |
  | 收笔 | 1 次 | 1 次 | 全量重算一次 |
  
  `tsc -p tsconfig.lib.json` 通过，地形相关 79 例单测通过。
- 修复地形编辑后「下沉 / 抬升区域出现与原地表完全不同、带硬直边的条形贴图」的问题，编辑区的纹理现在与周围影像同源、同尺度、连续过渡。
  
  - **整块烘焙地表影像**：原来只烘「编辑掩膜包围盒 + 40% 余量」，掩膜一长出烘焙盒，盒外顶点的 UV 就超出 `[0,1]`，被 `ClampToEdge` 夹到边界像素 —— 草地 / 树点 / 一条路被横向拉成整片，就是那块「条形贴图」；而且一旦补烘被限流失败，它会一直留在屏幕上。现在固定烘整块格网，UV 恒在 `[0,1]` 内，这类拉丝从结构上不再可能发生；副作用是不再需要「笔迹超界就补烘」那条链路，涂抹时不会再有补烘抖动。
  - **陡壁改用影像衍生色**：俯视正射影像铺到近垂直面上必然退化成竖条或 mip 塌陷后的纯色带，三向投影又会从影像别处抓内容、颜色对不上。现在坡度超过约 45° 且真的被挖填过的面，只取该点的影像平均色（与坑口、坑底严格同色）+ 按真实米取的各向同性颗粒 + 立面明暗；缓坡、平台、坑底仍原样输出影像，像素级不变。
  - **三向投影按「东 / 上 / 北」分解**：`setWallMaterial(..., { projection: 'triplanar' })` 原先用局部 ECEF 轴做投影，竖直方向几乎不变化，墙面会退化成一条纯色带；现在按真实地理轴拆分。
  - **基础影像贴图开启各向异性过滤**：斜视时贴图长边被压扁，原先 `anisotropy = 1` 会把编辑区糊成一格一格的条纹。
  - 挖填区按挖填量做一层很浅的整体压暗（最多 8%），让「挖下去了」在不改变贴图的前提下看得出来。
  
  ### 验收
  
  `tsc -p tsconfig.lib.json`、`vue-tsc -p tsconfig.json`、`vitest`（22 文件 406 例）、`docs:check` 全绿；新增 4 条守卫用例锁住「整块烘焙 / 各向异性 / 陡壁门控」三条约束。
  
  本地以程序化影像 + 平移地形搭了探针页复现与验收（`.workbuddy` 内的临时文件已清理）：修复前在离块心 300m 处落笔会刷出一块带竖条的绿色拉丝片，修复后同一操作只剩正常的贴图延续。
  
  > 注：真实天地图 / Ion 瓦片下的成片观感仍需在真机复核（本机拉不到 WMTS 瓦片）。
- 修复地形编辑区出现「一整块与周围影像完全不同的矩形色板」：取不到影像瓦片时不再让网格用顶点色顶上，改为分级渐进贴图。
  
  - **贴图未就绪时不再显示顶点色网格**：原先瓦片烘焙还在后台跑（实测 40s～4 分钟），网格先以顶点色显示，屏幕上就是一块带硬直边、颜色与卫星影像不符的矩形色板。现在烘焙期间网格保持隐藏，贴图到位后再放开。
  - **渐进式贴图**：先取一张覆盖整块的低层级瓦片（约 5 秒，同源但偏糊），再在后台依次烘中清、全分辨率两版，到了就无缝替换；高清失败时保留低清版，不让用户对着空白等两分钟。
  - **瓦片请求收敛**：并发 4→8、单张重试 4→2、超时 2.5s→1.5s、层级探针 3→2，整层放弃阈值也提前，避免个别限流瓦片把一次烘焙拖成几分钟。
  

## 1.10.1 - 2026-12-08

### 修复（Fixed）

- 修复地形编辑「下沉/抬升」时编辑区贴图破坏范围过大、与周围实时影像错位发虚的问题。
  
  ### 根因（三条，均为实测确认）
  
  1. **格距远大于笔刷半径。** `setArea({ size: 2400, segments: 160 })` 得到 16.8m 一格，12m 的笔刷连一格都盖不满，落笔却必须整格抬降，于是「点一下」就产生 5×5 格 = 84m×84m 的方块（目标破坏面积 452m²，实际 7056m²，15.6 倍）。远看方块只占几个像素，所以表现为「远距离还好、近距离特别明显」。
  2. **烘焙贴图分辨率低于原生影像。** 旧预设把层级压在 level 16（≈2.1m/像素），原生影像最高到 level 18（≈0.53m/像素），洞内被放大 4 倍，凑近必然发虚。
  3. **取贴图时只取「第一个能返回瓦片的图层」。** 图层顺序是 `[0] Ion 全局底图 → [1] 天地图`，实际取到的是最底层 Ion 的旧影像，而屏幕显示的是压在上面的天地图：刷的是新修的路面，贴上来的却是旧影像里的林坡草地。另外两家的瓦片矩阵起点不同（天地图 0 级 2×2 张、Ion 1×1 张），同 level 号的地面分辨率相差一倍，共用一个 level 会让其中一层整层取空。
  
  ### 改动
  
  - `libs/terrain/terrainEditMask.ts`（新增）：`buildEditMask` / `traceMaskRings`，按笔迹距离场生成编辑掩膜与裁洞轮廓，替换「按包围盒整块贴图」的旧逻辑；纯计算、无 Cesium / three 依赖，可在 Node 中单测。
  - `libs/terrain/terrainGrid.ts`：格网分段上限 256 → 1024，使「边长 ÷ 分段」能压到 1m 级；`importHeightField` 的校验上限同步放开。
  - `libs/TerrainEdit.ts`：
    - 掩膜改为「按真实改过的格子」生成，手绘多边形模式不再 `alpha.fill(1)`；
    - 掩膜以 `stride×stride` 单通道贴图（`uEditMask` + `aMaskUv`）下发，规避几何体重建与属性上传的时序问题；
    - 洞口轮廓跟随掩膜（`_syncTerrainClip` / `_applyTerrainClip` 支持多边形模式），`PAD / FADE` 各降到 1 格，`_clipInsetMeters()` 随 `feather` 收敛；
    - 烘焙参数改为按「0.5m/像素」定层级、画布 `>1400m` 用 4096 否则 2048，`maxTiles` 上限 1024；
    - `textureDrape` 默认 0，不再对坡面做 UV 推移补偿。
  - `libs/terrain/terrainTexture.ts`：
    - `buildImageryTexture` 支持传图层数组，按 Cesium 的合成顺序自下而上逐层叠到同一张画布（含 `layer.alpha`），拼出的就是屏幕上那张图；
    - 层级逐图层按「地表分辨率」反推（用各家自己的 `tileWidth` 与 0 级张数），不再共用一个 level 号；
    - `readyPromise` 加 1.5s 超时：影像服务被限流时它可能永不落定，直接 `await` 会把整张贴图卡死；
    - 瓦片并发收到 4，重试 4 次并加长退避，减少 `429` 造成的瓦片缺失（缺失瓦片会留下画布底色，表现为一块发灰的补丁）。
  - `views/example/terrain/terrainEdit.vue`：演示区改为 `size: 900, segments: 600`（≈1.68m 一格）、`feather: 40`。
  - `tests/terrainEditMask.test.ts`（新增）：掩膜与洞口追踪的 11 个用例。
  
  ### 验收数据
  
  | 项 | 改前 | 改后 |
  | --- | --- | --- |
  | 12m 笔刷单点破坏范围 | 84m × 84m | 23.5m × 23.5m（笔迹本身 24m） |
  | 30m 笔刷 | 117.6m × 117.6m | 与笔迹一致 |
  | 烘焙层级 / 画布 | level 16 / 2048（2.1m/像素） | level 18 / 2048（0.44m/像素，与原生同档） |
  | 瓦片缺失 | 数百张并发触发 429，失败处留底色 | 256 张全中、缺失 0、底色占比 0.08% |
  
  `tsc -p tsconfig.lib.json` 通过，`vitest` 全量 403 例通过。
  
  ---
  
  ## 第二轮：坑内影像「刷路面、贴草地 / 发虚」的层级与烘焙范围
  
  ### 根因（新增两条，实测确认）
  
  4. **烘焙层级落在了 17 级。** 预设 `metersPerPixel: 0.5` 换算出来正好是 17 级（≈0.53m/像素），而这一带 17 级瓦片是**另一套更旧、更绿的成像**；屏幕显示的是 18 级（≈0.26m/像素）。逐点取色对比：同一点 17 级为 `[54,81,37]`（深绿），18 级为 `[100,95,68]`（米黄路面）——这才是「刷的是路面、补上来是草地」的直接来源。
  5. **整块 900m 一起烘，分辨率被摊薄。** 画布边长固定 2048 铺满 ~1008m ≈ 0.49m/像素，比 18 级还软一倍，凑近必然发虚；而真正需要精度的只有编辑区那 60m 见方。
  
  ### 改动
  
  - `libs/terrain/terrainTexture.ts`：
    - 新增 `isBlankTile()`（4×4 缩略判断全黑瓦片）；
    - `drawLayer` 加**层级探针**：先取 range 中心瓦片，若是全黑（该层级在这片区域已无影像，Ion 19/20 级就是这张）就降一级重算，最多降 3 次，探针 2.5s 超时则不降级继续；
    - `drawTile` 把全黑瓦片计入失败，不再当有效图铺上画布；
    - 新增**整层放弃断路器**（`ok === 0 && bad >= 1` 不再重试，`bad >= 3` 置 `dead` 让 worker 排空剩余任务）：天地图 tk 被限流时整层 418，之前会白白重试几十次、拖十几秒。
  - `libs/TerrainEdit.ts`：
    - `_requestTexture` 改为**只烘编辑区包围盒 + 余量**（`_editClipBounds` 外扩 `max(0.00036°, 尺寸×0.4)` 并 clamp 到块范围），无掩膜时（刚进页面）先烘块心 240m 见方，避免启动即烘 256 张瓦片、4000² 画布；
    - 烘焙预设改为 `{ maxSize: clamp(长边/0.26, 256, 4096), maxTiles: 600, metersPerPixel: 0.26 }`，让 `pickLevel` 稳定落在 18 级（屏幕实际显示的那一级）。
  - `libs/terrain/terrainTexture.ts`：`level` 只由**真正取到瓦片**的图层写入（天地图整层失败时不再把 level 报成它探测到的 15，排查时不再误导）。
  
  ### 验收数据（5 点笔迹、半径 12m）
  
  | 项 | 改前 | 改后 |
  | --- | --- | --- |
  | 烘焙层级 | 17（另一套更绿成像） | 18（与屏幕同档） |
  | 烘焙范围 | 整块 ~1008m | 编辑区包围盒外扩 ≈235m |
  | 画布 | 2048 铺 1008m（0.49m/px） | 904×942 铺 235m（0.26m/px） |
  | 画布中心像素 vs 18 级真值 | `[33,59,18]` vs `[100,95,68]` ✗ | `[100,95,66]` vs `[100,95,68]` ✓ |
  | 画布透明像素占比 | 有（缺失瓦片处透空） | 0%（全不透明） |
  | 掩膜范围 | — | 58.8m × 30.2m |
  
  
  ---
  
  ## 第三轮：抬升无效、挖下去一块「黑」、洞沿亮点
  
  ### 根因（两条，实测确认）
  
  6. **抬升完全无效（笔刷方向钳制用错了参考系）。** `applyBrush` 里为了让「一次落笔只往一个方向走」，用 `targetHeight <= base ? … : …` 判方向。这里的 `base` 是**原始地面**，而目标标高在一串连续下沉之后仍低于原始地面 → 抬升时走进「挖方」分支，被 `Math.min(h, …)` 直接吃掉，`current` 一点不动。反过来也一样。改成用**本笔起始高度**（`strokeBase`）判方向：单笔内保持单调（不会来回打摆），笔与笔之间可以自由换向。
  7. **挖下去的坑壁被判成「被地形挡住」而丢弃。** Cesium 的 `globe.clippingPolygons` 只在**瓦片顶点**上算裁剪距离再沿三角形插值：洞口（几十米）比瓦片顶点间距还小时（低分辨率地形、`EllipsoidTerrainProvider` 下瓦片顶点间距可达百米级），洞里一个顶点都落不进多边形，**裁剪等于没生效**，整片原地形仍然悬在坑口上方。它高度没变、离相机更近，于是深度比较把坑壁的下半段整段判成遮挡 —— 低视角看进去就是一条横贯坑口的暗带；深挖时像整块被抠掉。这也解释了为什么「调亮岩土」只能治一部分：可见的那点亮，被挖掉的那段永远是底色。把洞口放大到能裁干净可以解决，但块面会变成一大片肉眼可见的贴片（烘焙贴图只覆盖编辑区包围盒），代价更大。
  
  ### 改动
  
  - `libs/terrain/terrainGrid.ts`：方向钳制改用 `options.strokeBase`（本笔起始高度），`TerrainEdit` 每笔开始时写入。
  - `libs/TerrainEdit.ts`：
    - `EARTH_APPLY_GLSL` 岩土色板整体提亮（线性 0.062~0.225 → 0.150~0.420），并在注释里写明「岩土可以暗，但不该比影像暗两个挡」；
    - `_bakeShading` 的方向性明暗下限 0.34 → 0.68，按开挖量的压暗 0.22 → 0.10：这两层都是**乘在**岩土色上的，叠起来会把坑壁压到 1/3 以下；
    - 地表材质加 `depthTest: false`：编辑区的表面直接以块面为准，不再和「裁不干净的原地形」比深度；`polygonOffset` 保留，供其后绘制的几何体做深度比较。代价（注释与变更说明里都写了）：立在编辑区里的模型 / 3D Tiles 会被块面盖住；
    - 撤掉上一轮临时加的「洞沿竖向裙边」：它只在洞沿留下一串亮点（顶边要靠 `globe.getHeight()` 采样，`EllipsoidTerrainProvider` 下这个方法会返回 -10596 这类离谱值），而且 `depthTest` 修好之后它已经无事可做。
  - `tests/terrainGrid.legacy.ts`：保持「平台内高度完全一致」的既有约束（`strokeBase` 方案下 403 例全通过）。
  
  ### 验收数据（探针脚本，Playwright + SwiftShader）
  
  | 项 | 改前 | 改后 |
  | --- | --- | --- |
  | 连续下沉 6 笔后抬升 4 笔（相对原始地面） | 最低点 -18m，抬升后仍 -18m | -18m → **-6m**（4 笔 × 3m） |
  | 单点反复落笔 | — | 沟底无横楞，逐笔严格累加 |
  | 拖动 40 段波浪笔迹后「被动过但 alpha≈0」的格子 | — | **0**（无透空洞） |
  | 35°/45°/12° 俯角下坑壁 | 横贯坑口的说明性暗带，坑壁下半段整段丢失 | 连续完整，台阶 / 等高线正常 |
  | 洞沿亮点 | 一圈稀疏亮点 | 无 |
  
  `tsc -p tsconfig.lib.json`、`vue-tsc -p tsconfig.json`、`vitest`（22 文件 / 403 例）、`docs:check` 全部通过。
  
  ---
  
  ## 第四轮：初次进入挖出黑块、下沉区远看边缘一条黑边
  
  ### 根因（两条）
  
  8. **初次建块的基准面是粗 LOD 的「当前渲染高度」。** provider 的 availability 是异步加载的：给 `viewer.terrainProvider` 挂上之后立刻建区域，`sampleTerrainMostDetailed` 会抛
     「requires a terrain provider that has tile availability」，整块退回逐点 `globe.getHeight()` 兜底。初次进入时镜头还在远景，那一层 LOD 在 900m 范围内几乎是常数、和真值能差几十上百米，块面整体沉进山里 —— 一挖洞就是黑块。点「重建区域」时瓦片已经加载完，采样走回正轨，于是「重建一次就正常」。
  9. **洞边到不透明块面只留 1 格（≈1.7m）。** 地形洞按瓦片顶点算裁剪距离、沿三角形插值判 discard，洞边落点有几米量级的误差；掩膜贴图还有半格线性过滤。洞边一旦被推进渐隐带（alpha<1），底下地形已被挖掉，低视角顺着地表看过去就是一条**贴着坑沿的黑边**；俯视时这一段被压扁，所以反面「拉近看又不明显」。截图里黑边宽度 3~5m，与 `PAD + FADE = 2 格 ≈ 3.4m` 的羽化带宽度一致。
  
  ### 改动
  
  - `libs/TerrainEdit.ts`：
    - `EDIT_MASK_PAD_CELLS` 1 → 5、`EDIT_MASK_FADE_CELLS` 1 → 2；`EDIT_MASK_CLIP_INSET` 同步取 5。
      洞的判据是 `dist ≤ pad - inset`，`inset` 必须跟着 `pad` 走，洞才仍然**等于笔迹本身**（取小了洞会跟着平台一起外扩，缓冲又没了 —— 正是之前 `pad=30 / inset=5` 那版「大洞口」的问题）。洞边到渐隐带留出 5 格 ≈ 8.4m 实心块面，插值误差穿不破。
    - `_sampleHeights`：采样前先等 `provider.readyPromise`（5s 上限，离线不能卡住建区域）；`sampleTerrainMostDetailed` 失败后**逐级下降** `sampleTerrain`（最多 4 级，availability 只覆盖到粗级别时不再整块失败）；渲染高度兜底改成每 4 顶点取一次，36 万次 `globe.getHeight()` 实测要七十多秒，降采样后秒级。
    - 新增 `_baseCoarse` / `_retryCoarseBase()`：兜底过、或「采样没报错但与当前画面高度差中位数 > 15m」时标记可疑，镜头停稳后重采一次；已经动过笔的不重采（`current` 与 `base` 已分叉，换基准会把坑抽走），交给「重建区域」。`_baseTries` 限制最多两次，采样服务一直不可用时收敛回当前画面。
  
  ### 验收数据
  
  | 项 | 改前 | 改后 |
  | --- | --- | --- |
  | 洞边到 `alpha=1` 边缘 | 1 格 ≈ 1.7m | **5 格 ≈ 8.4m** |
  | 洞口范围 | = 笔迹（`dist=0`） | = 笔迹（`inset` 与 `pad` 同步，仍 36 点环） |
  | `alpha=1` 平台格数（半径 12m 单点笔迹） | 665 格外的 1 格薄环 | 665 格，半径约 11 格 |
  | 基准高度兜底触发后重采 | 无此路径 | base 清零 → 镜头停稳后 0 → 619.6m，`_baseCoarse` 复位 |
  | 采样整块失败时的建块耗时 | 逐点 `getHeight`，实测 76s | 降采样后秒级（并为重采留出纠正机会） |
  
  `tsc -p tsconfig.lib.json` 通过，`vitest` 22 文件 / 403 例通过。
  
  ---
  
  ## 第五轮：初次进入涂抹整片变黑、涂抹波及范围是笔刷的两倍
  
  ### 根因（三条，`gl.readPixels` 定量实测确认）
  
  10. **`alphaMap`（边缘羽化）用错了 UV，把「烘焙影像盒」当成了「编辑块」。**
      `_makeSurfaceMaterial` 里 `map` 与 `alphaMap` 共用 `vMapUv`，而 `vMapUv = texture.uv(lng, lat)` 归一化到的是**烘焙影像盒**（`_requestTexture` 的产物），不是 1008m 的编辑块。首次进入时 `_editClipBounds` 还是 null，盒子只有**块心 235m×245m**（`halfLng=0.0012 / halfLat=0.0011`），块却是 1008m —— 块四角的 uv 是 `-1.64 ~ 2.64`，全在 `[0,1]` 之外。
      `CanvasTexture` 默认 `ClampToEdgeWrapping`，盒外一律采到边缘像素，而那圈像素的羽化值 `a = (0.5 + wobble·band·0.55)/band` 夹完是 **0 ~ 0.52** —— 于是盒外片元被 `alphaTest: 0.02` 成片丢弃；偏偏 `_syncTerrainClip` 照样把笔刷处的地形挖空了，**底下是洞，块面又不画 → 画到哪黑到哪**。
      定位证据（同一位置、同一笔，只摘掉 `material.alphaMap`）：
  
      | 材质 | 圆盘内纯黑像素 | 平均亮度 |
      | --- | --- | --- |
      | 带 alphaMap | **957 / 1793（53%）** | 16.9 |
      | 摘掉 alphaMap | **0 / 1793** | 65.4 |
      | 恢复 alphaMap | 955 / 1793 | 16.9 |
  
      之所以「重建区域后就正常」：`firstFlyTo` 贴地看出去，**屏幕可见地面离块心 213~385m，全在 117.5m 半宽的烘培盒外**；`focusArea` 把镜头拉远后块中心进入视野，落在盒内就没事了。
      而 `alphaMap` 本身已经冗余：块只在 `uEditMask > 0` 处可见，掩膜自己带 `PAD + FADE` 渐隐；掩膜 `margin`（`clipInsetMeters/cellM` = 72m）又把块面边缘 72m 内的 alpha 归零，羽化带（40m）完全落在 `margin` 之内 —— 它从设计上就**碰不到任何可见区域**，只剩下把可见区域打暗这一个副作用。
  
  11. **掩膜光晕 = `PAD(5) + FADE(2)` = 7 格 ≈ 11.76m，是「波及范围太大」的直接来源。**
      `applyBrush` 本身受限正确（实测 `movedCells` 范围 = 笔刷直径 25.2m），超范围全部来自掩膜平台 + 渐隐：实测 12m 笔刷单点 → 地形改动 25.2×25.2m，**可见贴图 48.72×48.72m**（≈2 倍笔刷直径）。
  
  12. **把洞环的顶点放在椭球面（`height = 0`）会让洞整体偏离笔迹 —— 这才是「光晕收窄后仍有一条黑边」的真凶。**
      上面第 11 条把光晕从 11.76m 收到 5.88m 之后，全屏扫描仍能在笔迹旁边找到一块 40×40px 从 `mean 54.7` 掉到 `mean 6.8`（`min 0`）的黑斑。归因实验（同一次落笔，分别摘掉地形洞 / 摘掉块面）：
  
      | 状态 | 黑斑均值 | 黑斑纯黑像素 | 全屏纯黑 |
      | --- | --- | --- | --- |
      | 块面 + 地形洞（现状） | 28.4 | 829 | 10797 |
      | **只摘地形洞（块面保留）** | **54.7** | **0** | **6823** |
      | 洞 + 块面都摘（纯 Cesium） | 54.7 | 0 | 7147 |
  
      即：黑是**地形洞**造成的，块面无辜；而黑斑所在格的掩膜 `alpha = 0`、离最近改动顶点 10.08m、在裁剪环**外** 8.4m —— 洞不该到那里。
      根因在 `_applyTerrainClip`：`Cartesian3.fromDegrees(p[0], p[1], 0)` 把裁剪多边形放在了**椭球面**，而这一带地表在 3764m。Cesium 的裁剪平面按顶点**三维位置**计算，顶点高度一变，同一个经纬度裁出来的洞在屏幕上就整体平移。把顶点高度当自变量扫一遍（单点笔迹，隐藏块面把洞完整露出来，量洞中心相对笔迹落点的偏移）：
  
      | 多边形顶点高度 | 洞中心偏移 (px) |
      | --- | --- |
      | 0（椭球面，原实现） | (+17, **+37**) |
      | 500 | (+14, +34) |
      | 1500 | (+10, +26) |
      | 3000 | (+4, +11) |
      | **3764（该处地表高度）** | **(0, +4)** |
      | 6000 | (−9, −17) |
      | 12000 | (−33, −71) |
  
      `height = 0` 时洞相对笔迹偏了约 8m。第四轮 `PAD = 5`（平台 8.4m + 渐隐 3.36m）刚好把它盖住，所以没暴露；本轮 `PAD = 2`（平台 3.36m）盖不住，洞就探出块面的不透明区 —— 洞底下没有地形、块面又不画，**透出背景 = 黑边**。
  
  ### 改动
  
  - `libs/TerrainEdit.ts`：
    - **移除 `alphaMap` 全链路**：`_makeMaterial` 里的挂载、`_ensureAlphaMapTexture` / `_disposeAlphaMapTexture` / `_makeEdgeAlphaMap` 三个方法、`_alphaMapTexture` / `_alphaMapGrid` / `_alphaMapBand` 三个字段、`_disposeSurfaceTextures` 里的调用。可见性与边缘过渡从此**只由 `uEditMask` 一处负责**（`alpha = map.a × uEditMask`，`map` 是不透明画布 → 恒等于掩膜值），不再存在「UV 基准不一致」的第二套 alpha。
    - `EDIT_MASK_PAD_CELLS` 5 → **2**、`EDIT_MASK_FADE_CELLS` 2 → **1**、`EDIT_MASK_CLIP_INSET` 5 → **2**（仍与 `pad` 相等，洞判据 `dist ≤ pad - inset` 使洞**继续等于笔迹本身**）。可见范围由笔迹外 11.76m 收到 **5.88m**。光晕能收到这么小，前提是洞本身放准（见下一条）；否则 `PAD` 必须反过来为裁剪偏移留余量，可见范围又会被顶回 48m。
    - **`_applyTerrainClip` 的裁剪多边形改用该处地表高度**：新增局部函数 `clipHeightAt(lng, lat)`，按格网（`grid.bounds / dLng / dLat / stride / base`）把环上每个顶点映射到对应顶点的 `base` 高程；环顶点本来就落在格网顶点上，所以是精确取值，块外的点回退到 0（保留旧行为）。两处 `Cartesian3.fromDegrees(..., 0)` 都改掉了：掩膜环路径、以及无环时的矩形兜底路径。洞因此贴在地表，实测偏移从 (+17, +37)px 收到 (0, +4)px，`PAD` 不用再为它让步。
    - **新增 `_textureBounds` + `_ensureTextureCoversEdit()` / `_editExceedsTexture()`**：`_requestTexture` 落图时记下真正烘到的经纬度范围（**必须写在 `_rebuild()` 之前**，否则重建回调里会自己触发自己），掩膜含 40% 余量一旦超出就 `window.setTimeout(350ms)` 补烘一次 —— 修掉「盒外 `map` 被夹到边缘像素 → 贴图拉丝」。防抖期间重复落笔不重复武装；`_textureRefitKey` 保证**同一个范围最多补一次**，影像服务取不到瓦片时不会无限重试；定时器到点时**重新判断一次**再决定烘不烘，避免「撤销后才触发」白烘一版块心盒、还把补烘键占死导致下次不补。
    - `setPolygon` / `clear` / `importData` / `setTextureEnabled` / `refreshTexture` / `dispose` 中所有 `this._texture = null` 的位置同步置空 `_textureBounds` 并清定时器（两者是成对不变量），`refreshTexture` 另外清 `_textureRefitKey`。
  
  ### 验收数据（干净重载，`?auto=1`，radius 12 单点，`gl.readPixels` 圆盘 R=24px / 1793 px）
  
  | 项 | 改前 | 改后 |
  | --- | --- | --- |
  | 初次进入、烘培盒外落笔的纯黑像素 | **957 / 1793（53%）** | **0 / 1793** |
  | 同位置（补烘后）纯黑 / 平均亮度 | — | 12 / 1793，64.7（画前实景 29） |
  | 贴图可见范围（12m 笔刷） | 48.72m × 48.72m | **33.6m × 35.28m** |
  | 笔迹外光晕（每侧） | 11.76m | **5.88m** |
  | 可见面积 | 2374 m² | **1185 m²（−50%）** |
  | 地形改动范围 | 25.2m × 25.2m | 21.84m × 23.52m（仍 = 笔迹） |
  | 裁洞环数 / 洞口 | 1 环，= 笔迹 | 1 环，= 笔迹（未变） |
  | **裁剪多边形顶点高度** | **0（椭球面）** | **3760 ~ 3771m（该处地表 `base`）** |
  | **洞中心相对笔迹的偏移（单点）** | **(+17, +37) px ≈ 8m** | **(0, +4) px** |
  | **块面可见下的黑斑（同一条浅弧笔迹）** | **5851 px** | **0 px** |
  | 首次烘培盒 → 补烘后 | 块心 235m（固定不动） | 235m → **104.1m（跟着笔迹走）** |
  | 补烘是否打转 | — | `textureToken` 空闲 3s 内 `3 → 3`，定时器已清 |
  
  ### 四个笔刷模式回归（同一点逐个「画→量→撤销」，每个 `afterUndo.moved` 必须归零）
  
  | 模式 | 改动顶点 | 改动范围 | 高程变化 | 光晕/侧 | 洞顶点高度 | undo 后 |
  | --- | --- | --- | --- | --- | --- | --- |
  | 下沉 lower | 151 | 21.84 × 23.52 m | mean **−2.498** | 5.88 m | 3760~3768 m | moved 0 ✓ |
  | 抬升 raise | 146 | 21.84 × 23.52 m | mean **+2.401** | 5.88 m | 3760~3768 m | moved 0 ✓ |
  | 整平 level | 148 | 21.84 × 23.52 m | mean **−0.002**（≈0，收到同一高程） | 5.88 m | 3760~3768 m | moved 0 ✓ |
  | 平滑 smooth | 4 | 3.36 × 6.72 m | mean **+0.068** | 5.88 m | 3761~3762 m | moved 0 ✓ |
  
  四模式的贴图范围都是 33.6 × 35.28 m（smooth 因只动到 4 个顶点为 15.12 × 18.48 m），裁洞环数恒为 1、撤销后环数归 0。
  
  平滑另做了一次单调性验证：先下沉制造起伏，再连续两笔平滑，落笔点 16m 半径内高度标准差 **2.949 → 2.938 → 2.929**（单调下降），撤销后回到基线 2.974。
  
  `applyBrush` 算法本身**一行未改**，`terrainGrid` / `terrainTexture` 未动；`tests/terrainEditMask.test.ts` 的 11 例全部显式传 `padCells / fadeCells`，不依赖常量。
  
  `tsc -p tsconfig.lib.json` 通过，`vitest` 22 文件 / 403 例通过。
  
  ---
  
  ## 第六轮：接缝生硬、默认开关、笔刷范围再收
  
  ### 改动
  
  1. **「显示等高线」「开挖面岩土」默认改为关闭。**
     - `TerrainEdit` 初始化：`_showGrid = true → false`、`_cutSurface = true → false`。
     - `setArea({ cutSurface })`：只有显式传 `true` 才开（原来 `!== false` 会把「不传」当开）。
     - 载入数据包 `applySnapshotUi` / `importData`：`view.cutSurface === true` / `view.contour === true`，缺字段一律视为关。
     - demo `terrainEdit.vue`：`showContour: true → false`、`cutSurface: true → false`。
     - 实测：进入页面后 `_showGrid === false`、`_cutSurface === false`。
  
  2. **接缝从「硬切」改成「软过渡」，同时缩小实心区。**
     - `EDIT_MASK_PAD_CELLS` 2 → **1**、`EDIT_MASK_FADE_CELLS` 1 → **2**、`EDIT_MASK_CLIP_INSET` 2 → **1**（`inset` 仍等于 `pad`，洞判据 `dist ≤ pad - inset = 0` 不变）。
     - 变化：**实心（alpha=1）范围**从「笔迹外 2 格 3.4m」收到「1 格 1.7m」（12m 笔刷 → 实心 27.4m，≈1.14 倍笔迹）；**渐隐带**从 1 格加到 2 格（3.4m），这一段的 alpha<1、底下真实地形没被挖掉，是真正的交叉淡入而不是硬切边。
     - 总 alpha>0 范围仍是笔迹外 3 格（≈5.9m，12m 笔刷 → 34m）。**这是软边的代价**：`pad + fade` 决定外沿，软化必须占格。实心区已经收到底（`pad` 再减到 0 就没有洞边余量）。
  
  3. **贴图取景余量 40m → ≈100m**（`_requestTexture` 的 `Math.max(0.00036, …)` → `0.0009`）。
     拖动时掩膜会长出上一次的贴图范围，盒外 UV 被 `ClampToEdge` 夹到边缘像素 = 一片带直边的糊斑。加大余量让短笔迹根本不会越界；画布分辨率按「范围 / 0.26m」定，余量放大不会把影像摊薄。
  
  ### 验收
  
  | 项 | 结果 |
  | --- | --- |
  | 进页面默认 `showContour` / `cutSurface` | **false / false** |
  | 下沉 `lower` | moved 149，实心外沿 1.7m，总外沿 5.88m，`deltaMean −2.58` |
  | 抬升 `raise` | moved 150，`deltaMean +2.419` |
  | 整平 `level` | moved 147，`deltaMean −0.013`（同高程） |
  | 平滑 `smooth` | moved 6，`deltaMean +0.069` |
  | 块面可见下被裁空的黑像素 | **0** |
  | 撤销后 / 裁洞环 | moved 0 / 环 0 |
  | `textureToken` 空闲 | `3 → 3`，无循环 |
  | `vue-tsc --noEmit` / `vitest` | 通过 / 22 文件 403 例 |

## 1.10.0 - 2026-12-06

### 新增 / 变更（Added / Changed）

- Road 道路插件：跟随相机固定在行进方向正后方，修掉「反转后镜头跑到模型前面」
  
  **修复**
  
  - `followCamera` 之前把 `HeadingPitchRange.heading` 写死成固定值（默认 0），相机方位与行进方向无关：
    正向朝东时相机在正北还看得过去，一反转朝西，相机就停在车头前侧。现在机位统一取
    「当前行进方位 + 180°」，转弯、换车道、`reverse` 之后镜头都会自动绕回模型背后。
  - 同时修掉 Cesium 的 180° 语义坑：`HeadingPitchRange.heading` 是相机**视线方向**（相机 → 目标），
    和「相机所在方位」相差 180°。`_followOffset(follow, cameraAzimuthDeg)` 内部统一折成视线角度，
    外部只按「相机站在哪个方位」理解。
  - `focusVehicle` 三个分支（three / Cesium 带朝向 / Cesium 无朝向）同样按行进方位选机位，
    非 three 分支改用模型自身旋转矩阵当参照系，0° 即正后方。
  
  **新增**
  
  - `RoadThreeLayer.vehicleHeading(id)`：按当前里程与 +2 m 采样点求路径切线方位角（0 = 正北、90 = 正东）。
    用切线而非资产朝向，反转与左右车道已包含在采样点里。
  - `followCamera.heading` 语义改为「相对行进方向的偏航偏移」：0（默认）= 正后方，30 = 往左偏 30°，
    180 = 绕到正前方看车头。类型注释同步。
  
  **示例页**
  
  - 模型朝向校准面板的提示补一句：跟随时若看到的是模型正面，说明该资产车头方向要校准一次（按模型地址保存）。
  
  **真机验证（Playwright + SwiftShader，Soldier.glb 沿东西向道路行走）**
  
  - 正向 `heading: 0`：行进方位 90°（东），相机方位 -90.0000°（西），差 180.0000°。
  - 反转 `heading: 0`：行进方位 -90°（西），相机方位 +90.0000°（东），差 180.0000°。
  - 截图复核：两种情况都是「模型背影 + 道路向前延伸」；把模型校准为 `yaw: 180` 后看到的是纯背影。
  - 结论记录：`Soldier.glb` 本体是 -Z 朝前，插件基准是 +Z 朝行进方向，直接绑定会倒着跑，
    属于资产朝向问题，用「前后翻转」校准一次即可（已写进研究文档 §12.9 与指南）。
  
  **指南**
  
  - `guides/road.zh.md` / `guides/road.en.md` 在车道 / 起点 / 反转一章新增「相机跟随始终在正后方」小节，
    说明 `heading` 的相对语义与 Cesium 视线角差 180° 的换算。
- Road 道路插件：车道侧绑定、起点里程与贴图 UV 方向修正
  
  **新增**
  
  - `VehicleBindConfig.lane: 'left' | 'center' | 'right'`：按道路宽度平分选车道，模型走在「该半幅的中间」（左 `+width/4`、右 `-width/4`），不再是整条路的中线；`laneOffset`（米）改为叠加在车道基准上的微调。
  - `VehicleBindConfig.startOffset`（米）：模型从道路上距起点该里程处出发；实现为 `rotatePathStart()`，把路径旋到该里程后继续行走，循环时首尾自然衔接。
  - 贴图 UV 方向修正：`material.uv = { swap, flipU, flipV, rotate }`，配合 `repeat` 解决「本地贴图上路后黄线横着长」的问题（`swap` 交换 U/V 让贴图的长度方向顺着道路走）。纯函数 `transformUv()` 可单测。
  - 导出 `roadLength / laneSideOffset / rotatePathStart / transformUv` 与类型 `TextureUvLike`，供业务侧自行计算车道中心与里程。
  
  **示例页**
  
  - 绑定区新增「车道（居中 / 左幅 / 右幅）」「起点（百分比，显示实际里程）」「微调偏移」。
  - 贴图材质新增「贴图方向（交换 U/V / 水平镜像 / 垂直镜像）」「贴图旋转」「平铺（每几米一次）」，切换即时重建路面材质。
  
  **真机验证**
  
  - 33m 宽道路、`lane: left` / `right`：模型距起点横向 8.250 m（= 33/4），左右分列中线两侧；`center` 为 0（仅 0.08m 行走漂移）。
  - `startOffset = 总长 50%`：出发点距道路起点 978.6 m（总长 1957.1 m）。
  - 竖向黄虚线贴图切换 `swap` 前后对比：切换前黄线段横穿路面，切换后沿道路中线纵向排列。
- Road 道路插件：起点里程改米制输入 + 行进反转，并同步文档 / MCP / 指南
  
  **新增**
  
  - `VehicleBindConfig.reverse`：反转行进方向，模型从道路终点一侧出发沿「终点 → 起点」行走；
    车道侧按新行进方向重新解释，所以 `lane: 'right' + reverse: true` 会落在物理上的另一半幅（符合靠右行驶直觉）。
    实现为纯函数 `reversePath()` 翻点序，再叠加车道偏移与起点里程，两条渲染后端共用同一套取点逻辑。
  - 导出 `reversePath` 供业务侧复用。
  
  **示例页**
  
  - 「起点」由百分比滑杆改成**米制输入框 + 滑杆联动**：可直接输入里程，超长自动钳到道路长度，
    旁边显示道路总长上限。
  - 新增「反转」开关（终点 → 起点），并补一行说明文案。
  - 车道 / 起点 / 反转变更后**自动重绑**选中道路上的全部绑定（沿用每条原有模型、动画、速度），
    不用再点一次「绑定沿路行走」才能看到变化。
  
  **文档 / MCP 同步**
  
  - `npm run docs:all` 重新生成 API 文档：`Road` 类（40 个成员）正式进入 `docs/api-index.json`。
  - `mcp/assets/api-index.json` 同步为新索引；MCP 的 `search` / `get_class_doc` / `get_example` 现在能查到
    `Road`、`attachVehicle`、`setModelOrientation`、`setVehicleAnimation` 与 `road` 示例，工具描述与 README 覆盖段一并更新。
  - MCP 冒烟测试加守门用例：索引缺 `Road` 或上述方法即失败。
  - 新增指南 `guides/road.zh.md` / `guides/road.en.md`（原理、初始化、切线杆、材质 UV、车道/起点/反转、
    朝向校准、动画、导出、排查清单），中英 README 增加道路章节与指南入口。
  
  **真机验证**
  
  - 344 m 长道路、`lane: 'right'`、起点 0：从起点一侧出发，经度递增（正向），横向落在行进方向的右侧。
  - 打开反转：出发点移到终点一侧（经度 104.0636 附近），行进方向反向（经度递减），车道随之换到另一侧。
  - 起点输入框填 300 m 后自动重绑：出发点里程 ≈ 300 m 处，无需二次点击绑定。
  - 单测 375 条全绿（新增 `reversePath` 用例），`tsc` / `vue-tsc` 通过，MCP 42 条单测 + 冒烟通过。
- Road 道路插件：贴图平铺按原图宽高比自适应，修掉「路面被拉伸、黄虚线缩成小方块」
  
  **修复**
  
  - 之前 `repeat.x` 虽然语义是「沿路每多少米铺一遍」，但示例页默认写死 8m：451×569 的竖版路面图被整张塞进
    8m，黄虚线被压成一排小方块、沥青糊成一片（横向 28m 与纵向 8m 的像素密度差了 4~5 倍）。
    现在按 `tile = 路宽 × (沿路方向图片边长 / 横向图片边长)` 推算，横向与纵向像素密度一致。
  - 补齐 Cesium 兜底后端的语义：`repeat.x` 统一按「米/遍」解释，渲染时换算成 Cesium 需要的平铺次数，
    同一份存档切后端贴图密度不再差一大截（`_buildMaterial` 增加道路长度入参）。
  
  **新增**
  
  - 纯函数 `suggestTextureTile(widthMeters, imageWidth, imageHeight, swap?, fallback?)`：
    按原图宽高比给出沿路平铺长度，非法尺寸回退，极端比例钳到 1~120m。
  - `RoadTextureUv.auto`：标记「按原图比例」，随材质一起存档，还原后重建仍保持自动推导。
  - 导出 `suggestTextureTile`（值导出），业务侧改路宽时按同一公式重算即可。
  
  **示例页**
  
  - 贴图区新增「按原图比例」开关（默认开），显示当前沿路平铺米数；关闭后才出现手工「贴图长度」滑杆，
    切换时把推算值落到滑杆、不跳变。
  - 选择 / 上传 / 手填图片地址后，先 `new Image()` 量原图尺寸再应用材质；改道路宽度、交换 UV 都会重算平铺。
  - 修正文案：「平铺」不再写成「每 N m 一次」的固定值，改为明确「沿路每 X m 一遍，横向铺满路宽」。
  
  **真机验证（28m 宽、100m 路、451×569 竖版贴图，开启交换 UV）**
  
  - 自动比例：`repeat.x = 35.33`（= 28 × 569/451），黄虚线沿路纵向排布，长度与间隔和原图比例一致。
  - 关闭自动、手工 8m：同一张图黄线变成长宽接近的小方块，沥青明显横向拉丝——即用户反馈的现象。
  - 路宽 28 → 14：`repeat.x` 自动 35.33 → 17.66（= 14 × 569/451），贴图不被重新拉扁。
  - 单测 80 条（道路）覆盖 `suggestTextureTile` 的竖版 / 交换 / 正方形 / 非法尺寸 / 极端长条。
  
  **指南**
  
  - `guides/road.zh.md` / `guides/road.en.md` 的贴图章节改写：讲清「横向铺满路宽、纵向由米/遍决定」，
    给出 `suggestTextureTile` 用法与系数公式，并补一条「素材自带黑边会在接缝处出现暗带」的说明。
- Road 道路插件：three.js 渲染后端、模型朝向校准与动画选择
  
  **新增**
  
  - `attachThreeRenderer({ three, scene, gltfLoader, modelForward, persistOrientation })` / `detachThreeRenderer()` / `isThreeRenderer()`：道路渲染后端可整体切到 three.js，与地形编辑器的 three 网格共用同一渲染器与深度（解决 Cesium `corridor + CLAMP_TO_GROUND` 与 three 编辑地形错层、骨骼模型在 Cesium 下不渲染的问题）。不接入 three 时仍走 Cesium 后端，行为不变。
  - 模型朝向校准：`setModelOrientation(url, { yaw, pitch, roll })`、`previewModelOrientation()`、`getModelOrientation()`、`resetModelOrientation()`、`suggestVehicleOrientation(bindingId)`。角度按模型地址存入 `localStorage`（键 `road-three-model-orientation-v1`），下次绑定或刷新自动套用；`VehicleBindConfig.modelOrientation` 会随道路存档一起导出 / 还原。
  - 动画读取与切换：`getVehicleAnimations(bindingId)`、`setVehicleAnimation(bindingId, name)`，切换即生效且写回绑定配置，无需重新加载模型。
  - 地表注入：`setHeightProvider()` / `setSurfacePicker()`，可把 three.js 地形编辑器的编辑结果作为道路高程与拾取来源。
  
  **修复**
  
  - 绑定模型「自带奔跑动画不播放」：原实现直接取 glTF 动画列表第一个，而多数资产把 `Idle` / `TPose` 排在首位，绑到路上看起来就是站着不动。新增 `pickLocomotionAnimation()`，按 run / jog / walk / drive / move 优先挑运动类动画，并跳过 t-pose / bind / idle，用户显式指定的动画名仍最高优先级。
  - 模型「躺平 / 方向不对」：`placeVehicle` 的铅垂方向原用「ECEF − 场景原点」坐标直接归一化，得到的是相对场景原点的方向而非当地法线，已改为 `(pos + origin).normalize()`。
  - 模型「完全看不见」：glTF 为 PBR 材质，无光源场景下全黑，补充 HemisphereLight + DirectionalLight 兜底；按包围盒将模型底面拉到原点避免陷进路面；未指定 `scale` 时按包围盒自动缩放到 2m 量级。
  - 切线杆拖拽无响应：`_pickLngLat` 的椭球兜底改用 `IntersectionTests.rayEllipsoid`（Cesium 1.10+ 已移除 `Ellipsoid.prototype.pick`）。
  - 控制点手柄尺寸：改为按相机高度逐帧注入 `setHandleScale(height * 0.006)`，高空视角下不再缩成 1~2px。
  
  **示例页**
  
  - `views/example/tools/road/index.vue` 切到 three 融合模式，新增「模型朝向校准」面板与动画下拉，移除旧的能力说明块。

### 修复（Fixed）

- Road 示例页：「贴图」材质默认图片改为内置 road.png
  
  **示例页**
  
  - 材质下拉选「贴图」时的默认图从「运行时 canvas 生成的 64×64 灰噪点」换成内置素材
    `public/static/data/images/Textures/road.png`（332×503 竖版沥青 + 黄虚线），
    不用先手填地址就能直接看效果、也能直接导出 GLB。
  - 绘制面板的贴图地址默认预填该素材，进入「贴图」即可落图；输入框占位文案同步为「默认内置 road.png」。
  - 页面挂载时先量一次默认贴图像素尺寸，`按原图比例` 的沿路平铺长度才能直接算出来（8m 宽 → 12.12m）。
  - 默认 UV 交换打开（`uvSwap: true`）：该素材是竖版、长边沿路，不交换会让黄虚线横穿路面。
  - 属性区「材质 → 贴图」在道路还没有贴图时也落到这张默认图，下拉不会再跳回「土路」。
  
  **真机验证（8m 宽、约 170m 长的道路）**
  
  - 选中道路 → 材质切「贴图」：材质为 `{ kind: 'image', image: '/static/data/images/Textures/road.png' }`，
    `repeat.x = 12.12`（= 8 × 503/332），俯视截图里黄虚线沿路纵向排布、线段比例正常。

- `containerId` / `threeContainerId` 支持直接传 DOM 元素
  
  **新增**
  
  - `containerId`、`threeContainerId` 现在既接受 dom id 字符串，也接受真实 `HTMLElement`。
    `createKit`、`initCesium`、singleImport 各入口走同一套解析，行为一致。
  - `kit.context.containerEl` / `kit.context.threeContainerEl`：容器解析后的真实元素。
    入口传 id 或传元素，拿到的都是同一个节点，不用再自己 `getElementById`。
    id 找不到、未传、或处于 Node/SSR 时为 `undefined`。
  
  **修复**
  
  - `ThreeJs` 之前用 `document.getElementById(containerId)` 取容器，传元素时会拿到 `null`
    并弹出 alert，three 融合整体不可用。现在统一走 `resolveContainer`，传元素可直接工作。
  - 自动创建 three 容器时不再把容器对象写进 `div.id`，此前会产出 `id="[object HTMLDivElement]"`。
  - `ThreeJs` 容器缺失时不再 `alert()`（阻塞 UI，SSR 下直接崩），改为 `reportError` 上报。
  - `ThreeScene.dispose()` 不再销毁传入的 viewer。viewer 的生命周期归 `createKit`（`ownsViewer`），
    之前提前 destroy 会让后续模块的清理拿不到 `viewer.dataSources`，切页时刷出
    `cleanup failed: Cannot read properties of undefined (reading 'remove')`。
  - `Base` 的 drawLayer 清理改为容忍 viewer 已销毁（`dataSources` 不存在直接跳过），销毁流程不再产生噪音。
  
  **示例**
  
  - `/tools/roadTerrain` 改为用 `ref` 传真实 DOM 元素（页面上不写 id），
    面板同步显示容器解析结果，可直观确认「元素直传」这条路径生效。
  - 同一示例把 `viewer` / `terrainEdit` 用 `markRaw` 存进组件。Cesium 对象一旦被 Vue 变成响应式代理，
    `TileAvailability` 的四叉树里会混进 proxy 节点，`parent` 链永远不等于根节点，
    `findMaxLevelFromNode` 一路走到 `undefined` 上读 `rectangles` 抛错，地形瓦片全废、页面黑屏。
  - 世界地形改为「建 viewer 前预取 + 建好后挂载」，并监听 `scene.renderError`：地形真的坏掉时
    退回 0 高程平面继续演示，不再把渲染循环停掉。
  - 底图换成天地图影像 + 注记（与「地形重建」示例一致），避免部分网络下 ArcGIS 瓦片超时导致地表无贴图。
  - 修掉面包屑 `transition-group` 上误用的 `mode="out-in"`，不再刷
    `Extraneous non-props attributes (mode)` 的 Vue 警告。
  
  **测试**
  
  - 新增 `tests/container.test.ts`：覆盖 `resolveContainer` / `isElement` / `containerIdOf`
    以及 `createContext` 的容器解析（id 与元素两种写法、找不到、缺参报错）。
- 道路贴合地形修复 + `createKit` 响应式代理告警
  
  **修复：路面在起伏 / 横坡地形上悬空、穿山**
  
  - `Road._positionsFromLngLat()`：`clamp` 为 `terrain` / `ground` 时**每个采样点都重新取地表高程**
    （`heightProvider` 优先，其次 `globe.sampleHeight` / `getHeight`），采样失败才回退控制点上带的
    `height`，再退到上一个有效高程。以前优先信任落点高程，两个控制点之间被样条线性插值成一条直坡，
    山地必然一段悬空、一段插进山体。
  - `Road._centerlineLngLat()`：样条加密后再用新增的 `densifyPoints()` 按 8 m 弧长补密，
    长直段不再出现「几十米一个采样点」。
  - `RoadThreeSurface` 新增可选的 `left` / `right` 边线：three 后端按边线各自的高程建网格，
    横坡上路面左右两侧分别贴地，不再共用中心线高度（一边悬空一边切进地形）。
    断面高差同时封顶在中心线 ±`min(4, max(1, width*0.25))` 米：36 m 宽的路横穿 60 m 挖方立面时
    两边各取真实地面高，路面会被拉成一堵竖墙，封顶后是「贴着坡的斜带」。
    不传边线时退回原来的法线偏移行为，向后兼容。
  - three 路面整体抬高 `ROAD_SURFACE_LIFT = 0.3 m` 并给材质加 `polygonOffset`：
    路面高程和地形网格顶点几乎重合，共用深度缓冲时会 z-fighting —— 表现就是「路面陷进山里、
    只剩零碎几块露出来」。30 cm 肉眼不可见，但能吃掉双线性采样与三角面插值之间的差。
    绑定模型同步抬高，不会陷进路面。
  - `roadCore.ts` 新增 `densifyPoints()`、`ROAD_MAX_SAMPLE_METERS = 8`、`ROAD_MAX_SAMPLE_POINTS = 4096`，
    并从包入口导出；`tests/road.test.ts` 补 4 个用例（短段不插点、长段按间距补点、点数封顶、非法入参退化）。
  
  **文档：别把 kit / viewer 交给响应式容器**
  
  - `createKit` 的 JSDoc 增加 `@remarks` 警告：Vue `reactive` / `data()` / 深层 `ref`、MobX 深 `observable`、
    Svelte 深度 store 等**任何递归包代理**的状态容器都会让 Cesium 内部的身份比较失效，典型症状是
    `Failed to obtain terrain tile ... Cannot read properties of undefined (reading 'rectangles')`
    加整屏漆黑；明确写出这不是 Vue 专属，并给出 `markRaw` / `shallowRef` / `toRaw` / 组件外变量等做法。
  - `initCesium`（兼容入口）与 `useCesiumKit` 的文档同步该警告；`mcp` 的 `get_quickstart` 输出与
    `mcp/README.md` 增加同一段「生成代码时的硬性提醒」，避免 AI 生成集成代码时重犯。
  
  **示例页 `/tools/roadTerrain`**
  
  - 面板补「结束笔刷（Esc）」显式入口（模板 / `Esc` 都能收笔，左键还给相机），并补复选框样式。
  - 新增「隐藏 / 显示控制点」（`setHandlesVisible` + 收起切线杆）：几何调好后只留路面，
    方便看贴合、材质和模型；隐藏状态在重新选中 / 新建道路后保持。
  - 路宽 / 材质 / 抬高改动实时应用到选中道路（`setWidth` / `setSurface`），不再是「只对新画的路生效」。
  - 新增模型演示：选模型 + 相机跟随 / 循环开关 + 「绑定并行驶 / 停止 / 看模型」，
    走 `attachVehicle` / `stopVehicle`，并监听 `vehicleStop` 同步计数。
  - 相机：
    - `Road._liftCameraAboveTerrain()`：跟随机位若落到地表以下就沿铅垂方向抬到地表以上再恢复朝向。
      沟谷 / 挖方立面旁跟随经常把相机塞进地形内部，Cesium 只渲染地球正面，画面就整片黑（只剩模型）。
    - 「相机跟随」勾选框改为**即时生效**（`setVehicleFollow`），不再只影响之后新绑的模型。
    - 新增「跟随距离」滑杆（10–160 m）：跟随开启时每帧 `lookAt` 会覆盖滚轮缩放，只能靠这个滑杆调远近。
    - 新增「看模型」按钮：一次性把相机拉到模型旁边，不锁相机。
- Road 新示例页：道路 + 地形编辑（验证「路能不能贴到改过的地形」）
  
  **新增**
  
  - `src/views/example/tools/road-terrain/index.vue`，路由 `/tools/roadTerrain`，菜单「道路+地形」：
    同一页里先用地形笔刷 / 模板改地形，再沿地形画路，用来直观验证路面贴的是**编辑后**的表面。
  - 模式互斥：`① 编辑地形`（左键给笔刷）与 `② 画道路`（左键给绘制），切换时自动
    `enableBrush(false)` / `cancelDraw()`，两个左键不打架。
  - 「贴合核对」面板：显示选中道路中点的编辑面高程（`sampleHeight`）、原始地形高程
    （`globe.getHeight`）与高差，直接证明有没有吃到编辑面；另有「按当前地形重算道路」手动兜底。
  - 地形改完自动重算：鼠标松开（`LEFT_UP`）、应用模板、撤销、重建区域四条路径都会重新
    `setHeightProvider()`，路面按新地表重建。
  
  **接入方式（页面里就三行）**
  
  ```ts
  kit.road.attachThreeRenderer({ three: THREE, scene })
  kit.road.setHeightProvider((lng, lat) => kit.terrainEdit.sampleHeight(lng, lat) ?? undefined)
  kit.road.setSurfacePicker((pos) => {
    const hit = kit.terrainEdit.pickSurface(pos)
    return hit ? { lng: hit.lng, lat: hit.lat, height: hit.height } : null
  })
  ```
  
  **真机验证（Playwright + SwiftShader，真实鼠标操作）**
  
  - 原始地形上画 4 点、14m 宽的道路：控制点采样 0 / 原始地形约 -0.03，差 ≈ 0。
  - 切地形模式按住左键在路中段挖一笔（半径 130m、每级 3m），松开后同一批控制点高程变为
    `[0, 0, -69, 0, 0]`，核对面板「编辑面 -69.00 / 原始地形 -2.05 / 高差 -66.95」。
  - 俯视与低角度截图：沥青带顺着沟底折下去，坑壁处贴着立面走，不再横穿、不悬空。
  - 贴图材质同样贴合：`repeat.x = 21.21`、`uv.swap = true`，黄虚线沿路纵向排布。
  - `vue-tsc` 通过；控制台无应用错误（仅外部影像服务 401）。
  
  **指南**
  
  - `guides/road.zh.md` / `.en.md` 新增「贴着编辑后的地形画路」一章：讲清为什么必须 three 后端 +
    两个注入，`undefined` 如何回退原生地形，以及改完地形如何让路面重算；
    「完整示例」补上新 Demo 入口。

## 1.9.0 - 2026-12-05

### 新增 / 变更（Added / Changed）

- 地形编辑新增模型贴地能力：
  
  - `sampleHeight(lng, lat, options?)`：取编辑后地表的高度（含沉降与边缘对齐修正），格网外退回真实地形，取不到返回 `null`；
  - `placeOnSurface(object3D, lng, lat, offset?, options?)`：把 three 对象钉在编辑后的地表上，`apply`、笔刷涂抹、`undo`、`importData`、`clear` 后自动重新落位；
  - `unplaceOnSurface(object3D)`：解除绑定；
  - `pickSurface(windowPosition)`：屏幕坐标取编辑后地表落点（坑内也能拾取），返回 `{ lng, lat, height, edited }`，可直接接 `placeOnSurface()`；
  - 新增 `TerrainSurfaceSampleMode` / `TerrainSampleHeightOptions` / `TerrainSurfaceBinding` / `TerrainSurfacePickResult` 类型，支持 `footprint` + `mode: 'max'` 抑制台阶、坑壁处的穿模；
  - `terrainGrid` 抽出纯函数 `sampleGridHeight()`，可脱离 Cesium 单测。
  
  地形编辑新增材质替换能力：
  
  - `setFloorMaterial(source, options?)`：把坑底 / 平台这类**近水平面**换成任意贴图（URL / Blob / File / Image / Canvas / THREE.Texture），传 `null` 复原；
  - `setWallMaterial(source, options?)`：把坑壁 / 台阶立面这类**陡立面**换成另一张贴图，默认三向投影，竖直面不会被拉成条纹；
  - 两种材质都只作用在**被真正挖填过的面**上：平面 / 立面的分界用高度场坡度（相邻高差 / 格距）判定，不用顶点法线（法线被相邻缓坡平均后会失灵，陡壁进不了立面区间）；没编辑过的平地、天然陡坎一律保持原影像，不会被材质盖住；
  - 远景按「一块贴图占多少像素」淡出到贴图平均色（`tileSize` 是米/块，2.4km 场地建议 30m 以上），避免远处拍成一层规则小网格；
  - `clearSurfaceMaterials()`：一次清掉两种材质；
  - `addSurfacePatch({ positions, map, tileSize, opacity })`：手绘多边形铺材质，烘焙进地表贴图；`removeSurfacePatch(index)` / `clearSurfacePatches()` / `getSurfacePatches()` 配套管理；
  - `beginDraw({ purpose: 'patch' })`：绘制模式，草稿线贴编辑后的地表走，画完只回调多边形、不会重建地形块；
  - 手绘草稿线在 `patch` 模式下默认改成金黄 `#ffb300`、线宽 6、glow 降到 0.06、填充提亮到 0.24——原来的浅青线压在深色坑底上几乎看不见落点；`region` 模式的颜色与线宽保持原样；
  - 新增 `TerrainMaterialRole` / `TerrainTextureSource` / `TerrainMaterialOptions` / `TerrainSurfacePatchOptions` / `TerrainSurfacePatch` 类型；
  - 快照新增可选字段 `materials`（`TerrainMaterialSnapshot`），只记录 URL 来源的贴图，`File` 来源在 `importData()` 后需重新上传。
  
  地形编辑新增「计划回放」，让外部（AI / 后端配置 / 批处理）能成套下发地形改动：
  
  - `runPlan(plan)`：执行一份可序列化的步骤单，`polygon` / `apply` / `template` / `water` / `contour` / `floor` / `wall` / `patch` / `clearPatches` / `clearMaterials` / `undo` / `clear` 逐项对应实例方法，出错的步骤号与 `op` 会写进错误信息；
  - 新增 `terrain/terrainPlan.ts`（纯函数 + 类型）：`normalizeTerrainPlan()` 校验 `op`、必填字段、经纬度范围，可脱离 Cesium 单测；
  - `polygon` 是可选的：实例本身已带着编辑范围，「在当前范围下沉 40m」这类计划不必再圈一遍；只有计划与实例都没有范围时才在 `runPlan()` 里拦下，并指出是第几步；
  - 新增 `TerrainPlan` / `TerrainPlanStep` / `TerrainPlanOp` / `TerrainPlanPosition` 类型；
  - 计划不重算高度场：形变仍走 `deformTerrain()` / `applyTerrainTemplate()`，外部只描述「做什么」，不复制一份地形算法。
  
  水面高程改按「实际挖深」计算：
  
  - `waterLevel` 的 0~1 语义由「原平均高度 → 坑底」的百分比改为「本次实际挖掉的平均深度」的百分比（`'auto'` = 0.6）；`> 1` 仍是绝对高程；
  - 起因：起伏 800 m 的山区选 5.7 km² 范围时，旧基准把「原平均高度」当坑口，水面被算到山腰上，看上去像一块悬空的蓝板；现在水面贴着坑底往上抬，不会跑出坑；
  - 水位解析抽成纯函数 `resolveWaterLevel(grid, level)`（`terrain/terrainGrid.ts`），可脱离 Cesium 单测；没有下挖（只抬升 / 只平滑）时水面贴坑底最低点。
  
  示例页（`/terrain/terrainEdit`）新增「模型拖拽测试」：放一个 three 盒子，用 `pickSurface()` 拾取落点、`placeOnSurface()` 贴地，左键拖动即可换位置，用来直接验证「模型放到编辑后的地形上不漂浮、不穿模」，并演示地形再次挖填后模型自动重新落位。

## 1.8.0 - 2026-12-03

### 新增 / 变更（Added / Changed）

- 新增 `kit.earthwork` 土方模块：分层方量 + 放坡台阶 + 两期对比 + 报表导出
  
  - `kit.earthwork.plan()`：按范围采样真实地形，生成基坑 / 堆土 / 平台设计面，逐单元积分并按土层拆分
  - 范围支持正方形、包围盒、任意多边形（`polygon`），顶点顺序不限，闭合点自动去掉，可直接接地图手绘结果
  - 设计面按边界的距离放坡（坡比 `1:n` 逐顶点计算），支持台阶量化；范围外保留原地形，坑口与周边无缝
  - 报表含 `cut` / `fill` / `net` / `balance` / `byStrata` / `slopeArea` / `flatArea` / `haulDistanceAvg` 与质量提示
  - 导出：`toMarkdown()` / `toCsv()` / `toJSON()` / `exportGeoTIFF({ source: 'delta' })`
  - 新增 `job.render()`：把挖填分布渲成贴地色块 + 范围边框（`mode: 'delta' | 'range' | 'both'`），
    `earthwork.clearRenders()` 一次收掉；配 `deltaTexture()`（纯函数，返回 RGBA）可自行出图
  - `job.preview()` 把设计面推进 `terrainEdit.importHeightField()`，算完即可看到挖开的坑
  - 新增子路径 `cesium_dev_kit/earthwork`，同时导出土方纯计算 API（`planEarthwork` / `designSurface` / `integrateEarthwork` / `deltaTexture`），可在 Node 端离线算量
  - 任务参数随 `kit.twinScene` 场景文档保存，还原时按当前地形重算
  - 新增「土方计算」示例页（手绘圈定范围、点选中心、平地/真实地形切换、开挖地形与挖填分布双视图）与中英文实战指南
  
  修复：`draw.drawPolygonGraphics()` 右键结束时，鼠标悬停点会顶掉最后一个真实点击的顶点，
  导致画出的多边形少一个角、多一个偏移点；现在右键会换回最后落下的顶点。

## 1.7.2 - 2026-12-03

### 修复（Fixed）

- 发版流程：脚手架锚点改为「必要时才动」，发库不再牵连脚手架发版
  
  - 新增 `npm run kit:range`（必要时抬锚点）/ `kit:range:force`（强制抬到当前版本）/
    `kit:range:check`（只校验，CI 用）。锚点覆盖当前库版本时 `--write` 不写任何东西，
    日常发版不会产生脚手架 diff。
  - 校验口径从「起始版本必须等于库版本」放宽为「库版本必须落在该范围内」，
    `^1.6.0` 之于 1.7.1 不再误判；此前每次 patch 发版都会被拦。
  - 校验从脚手架的发布步骤前移到 `release.yml` 的发布前阶段：失败时 npm 上什么都还没发，
    不会再留下「库已发布、脚手架没发」的半成品版本。
  - `create-twin-app` 仍然独立发版，但只有在它的 `version` 升过的时候才真正 publish，
    其余情况自动跳过。

## 1.7.1 - 2026-12-02

### 修复（Fixed）

- 修正场景文档指南与 README 里错误的适配器示例
  
  - 手册、README（中英）里的视频适配器示例原本调用 `kit.video.addCamera()` / `clearAll()`，
    这两个方法并不存在；改为真实 API：`video.attach()`、`captureState()`、`applyState()`；
  - 说明 `terrain` / `tiles` / `video` 三个适配器由 `createKit()` 自动注册，单独引入 `TwinScene`
    时才需要 `createTerrainAdapter` / `createTilesAdapter` / `createVideoAdapter` 手动挂；
  - 补充视频节点在文档里的真实形状（`type: 'custom'`, `kind: 'video'`，payload 为完整 `VideoState`）
    以及「只存带 url 的相机、已存在的只更新位姿」这两条还原行为；
  - 更正 MCP 工具名 `scene_get` / `scene_apply`（已实现，不再是待办），
    「下一步」里 `kit.tiles` / `kit.video` 两条已完成项换成真实待办。

## 1.7.0 - 2026-12-02

### 新增 / 变更（Added / Changed）

- feat(video): 新增「图上四角标定」，只在图上点 4 下就能标定机位，并修掉取消操作被当成取点完成的问题
  
  - 新增 `session.pickCorners()`：依次在图上点画面左上、右上、右下、左下角落在地面的位置，
    画面点由库按边框补上（`cornerPairs()` / `CORNER_UVS`），不用再开预览窗。
    解算仍走同一条链路，拿到的是真实机位而不是贴图，视锥 / 遮挡 / 距离裁剪照常可用
  - 新增错误码 `CANCELLED`：预览窗「关闭」改为取消（以前会当成正常结束，哪怕一个点都没点
    也会继续走到地图取点，最后报「至少需要 4 个控制点」）；地图取点新增 `Esc` 取消，
    两个入口都抛 `code: 'CANCELLED'`，调用方 `try/catch` 即可区分取消与真失败
  - 四角模式下 `solve()` 不再给出「恰好 4 个点，建议补到 6 个」的提示（该模式天然只有 4 点），
    改为在点不够时明确提示需要的顺序
  - 示例页「视频融合」新增「图上四角标定」按钮，指南补充两种标定的适用场景与限制
- feat(video): 新增 `kit.video` 视频融合与标定辅助，把监控 / 无人机画面按真实机位投到地形上
  
  - 新增 `kit.video`：`attach` / `get` / `list` / `update` / `focus` / `reprojectAll` /
    `remove` / `clear` / `calibrate` / `solve` / `captureState` / `applyState` / `probe`；
    句柄另有 `pose` / `setPose` / `setOpacity` / `setShow` / `focus` / `reproject` /
    `state` / `meshStats` / `remove`
  - 三种视频源三选一：`url`（mp4 等）、`stream`（`MediaStream`，可直接接摄像头 / WebRTC）、
    `element`（复用已有 `<video>`）；带 `url` 时才参与场景持久化
  - 投影链路：像素网格 → 视线射线 → 地形求交 → 三角网 + `MaterialAppearance`，视频逐帧贴图。
    `density` 分 `low` / `medium` / `high`（32 / 64 / 112 列），`project: 'terrain' | 'flat'`
    决定贴合地形还是贴水平面，`maxDistance` 裁掉过远射线
  - 遮挡：`mask: 'depth' | 'none'`。`depth` 走深度测试，楼体正常挡住画面；`none` 恒定置顶
  - 标定：`calibrate(options)` 开一个交互会话，`pickImage(n)` 在画面上取点、`pickWorld(n)`
    在地图上取对应地面点，`solve()` 解算、`apply(id)` 写回；不想交互就直接
    `solve(pairs, { image, fov })` 传一组控制点。纯函数 `solvePose` / `refinePose` / `verifyPose`
    做 DLT 解单应 → 位姿分解 → 高斯牛顿精修，结果带重投影 RMSE、逐点残差与最大误差
  - 地形精度：后台用 `sampleTerrainMostDetailed` 预采 17×17 高程格网（外扩 25%），
    避免 `globe.getHeight` 在瓦片未加载时给出假高程把整片投影拉进地下；采完自动重算并发 `update`
  - 视频纹理绕过 Cesium 的一个限制：`Material.getUniformType()` 不认 `HTMLVideoElement`，
    会给 video 元素挂 `type = 'sampler2D'` 标记走原生视频纹理，省掉每帧 `drawImage` 进 canvas
  - 状态：`captureState()` / `applyState()`，并内置 `createVideoAdapter()` 接入场景文档
  - 新增 `cesium_dev_kit/video` 子路径（第 22 个），示例页「视频融合」，
    指南 `guides/video.zh.md` / `guides/video.en.md`

### 修复（Fixed）

- fix(video): 手动标定后视频停在一帧，以及图上取点没有落点反馈
  
  - 预览窗不再把投影用的 `video` 元素搬进面板：它是材质贴图的纹理源，离开文档后浏览器会
    降级解码，Cesium 只在 `readyState >= 2` 时 `copyFrom`，贴图就永久停在最后一帧。
    改成 canvas 逐帧镜像，源元素原地不动（这就是「手动标定完视频不动了、四角标定却没事」
    的原因）；关窗时顺手把被挂起的视频推回播放
  - 自己创建的 `video` 挂进文档里一个不可见的停放容器，避免长期 detached 被降级解码；
    调用方传入的 `element` 不动
  - 地图取点新增可视反馈：每个落点画一个带序号的青色标记（四角模式写「左上角 / 右上角 /
    右下角 / 左下角」），屏幕底部提示条实时显示已取几点、下一个该点哪个角
  - 点到天空或空白处不再静默丢弃：提示条变黄说明这一下没落在地面上
  - 取消（Esc）或会话结束（`dispose()`）会清掉落点标记与提示条，不留残留实体和 DOM
- fix(video): 修掉投影「悬在半空」成一张水平面，以及视频停在一帧不动
  
  - 高程来源改成「格网 → 当前渲染地形 → 兜底平面」三档兜底。以前格网外的点直接退回
    相机脚下的兜底高度，一整片顶点压到同一个常数上，投影就变成悬空的水平面
  - `update()` / `reproject()` / `reprojectAll()` / `applyState()` 统一走
    `_refreshTerrain()`：机位被标定挪走、旧格网盖不住新范围时丢掉旧格网重采。
    这条是「四角标定完还是悬空」的直接原因
  - 地形采样失败不再一错到底：先按最详细层级采，失败或全是无效值就退到粗层级，
    再失败按 1.5s 倍数退避重试三次；采样期间机位又变过会在这一轮结束后补采
  - `tilesLoaded` 后仍没有精确格网时补采一次，避免一次瓦片请求失败就永远停在兜底平面
  - 视频播放不再只调一次静默 `play()`：`loadeddata` / `canplay` / 延时各重试一次，
    仍被浏览器拒绝时通过 `error` 事件带出原因，而不是让画面悄悄停在一帧
  - 示例页新增「高程 min~max（差）」与「播放状态」两行读数：高程差为 0 就是地形没采到，
    播放状态能直接区分「视频没播」和「投影没刷新」

## 1.6.0 - 2026-12-01

### 新增 / 变更（Added / Changed）

- 新增 3D Tiles 模块 `kit.tiles`
  
  - 加载：`add(url, options)` 支持 SSE、显存上限、阴影、请求头、整体抬高与自动定位
  - 定位与拾取：`flyTo()` / `pick()`，拾取结果带 batchId 与属性表
  - 样式：`buildCategoryStyle()` / `buildRangeStyle()` 生成 Cesium3DTileStyle，支持清除
  - 体检：`inspect()` / `diagnose()` / `toMarkdown()`，覆盖加载失败、悬浮、埋入、
    包围球异常、SSE 偏高、显存偏高六类结论
  - 状态：`captureState()` / `applyState()`，并内置 `createTilesAdapter()` 接入场景文档
  - 新增 `cesium_dev_kit/tiles` 子路径（第 21 个），示例页「3D Tiles 管家」与指南
- feat(twin-scene): 新增场景文档模块，把场景抽象为可存储 / 可传输 / 可回放的 JSON
  
  - 新增 `kit.twinScene`：`capture` / `apply` / `exportScene` / `importScene` / `save` / `load`
  - 五类节点：相机、图层（影像 / 数据源 / 3D Tiles）、标注、分析结果快照、自定义（适配器）
  - 纯数据层 `twinSceneCore`：schema 校验、版本迁移、diff、摘要，无 Cesium 依赖、可单测
  - 适配器机制：`registerAdapter` 让视频、土方等模块随场景一起存取；`terrainEdit` 已内置接入
  - 新增 `cesium_dev_kit/twin-scene` 子路径（第 20 个）、示例页与 `guides/scene-document.zh.md`
  - 已知边界：v0 不重建新图层、不重算分析、只捕获模块自身创建的标注
  - 采集时跳过空数据源：kit 的绘制 / 图形模块会各自挂一个空的 `drawLayer` / `graphicsLayer`，
    之前它们会全部进文档，一个两图层的场景能采集出 30 个节点
  - 数据源图层支持按 **name** 兜底匹配：id 是采集顺序生成的，业务重建图层后必然对不上，
    名字才是跨会话稳定的锚点

- 新增 `kit.perf` 性能体检模块：采样真实帧间隔，输出 FPS / P95 帧耗时 / draw call / Entity / 瓦片与内存指标，
  给出 6 条可执行处方（按需渲染、放宽 SSE、限制瓦片缓存、关闭 MSAA、关闭阴影、Entity → Primitive 建议），
  支持一键应用 / 撤销、前后对比 `benchmark()`、Markdown 报告，以及基于影子 DOM 的无框架浮层。
  
  新增 `cesium_dev_kit/perf` 子路径，导出纯计算函数（`computeFrameStats` / `evaluateSuspects` /
  `buildPrescriptions` / `reportToMarkdown`），可脱离 viewer 单测。

## 1.5.1 - 2026-11-28

### 修复（Fixed）

- fix(terrain): 修复关闭「显示等高线」后编辑区漆黑、控制台刷屏 `glDrawElements: Must have element array buffer bound`
  
  **根因**：地表材质是「透明 + `DoubleSide`」，three 会把这种材质拆成「背面 + 正面」两遍绘制
  （`renderObject` 里临时改 `material.side` 并 `needsUpdate`）。两遍对应两个 shader program，
  而 three 的 `bindingStates` 按 `geometry.id + program.id` 缓存 VAO —— 同一块地表因此有两个 VAO。
  元素缓冲只在 VAO 首次建立或 `forceUpdate` 时被显式 `bindBuffer`，第二个 VAO 一旦遇到程序重建
  （比如等高线材质被 dispose）就会丢掉元素缓冲：从上方看时背面那遍被剔除，正面那遍
  `drawElements` 失败，整块地表不画，表现为编辑区一片漆黑。这也解释了为什么
  「影像贴图关掉再打开」（触发一次完整 `_rebuild`）能恢复，以及恢复后勾选/取消等高线都不再坏。
  
  - 地表、水面、笔刷圆盘材质统一加 `forceSinglePass: true`：透明 + 双面只画一遍，外观不变，
    draw call 减半，也不会再产生第二个 VAO。
  - 融合渲染每帧改用 `renderer.resetState()`（连 `bindingStates` 一起重置并强制重绑），
    保证每帧第一笔绘制都会重新绑定 VAO 与元素缓冲。
  - `setContourVisible()` 不再整块重建地形，只增删等高线对象。
  - 影像 / 羽化贴图按画布与格网缓存复用，范围变化、关闭贴图、`clear()` / `dispose()` 时释放，
    避免反复重建时 3072²（约 50MB）纹理泄漏把显存吃满。

## 1.5.0 - 2026-11-28

### 新增 / 变更（Added / Changed）

- `Analysis` 空间分析能力扩展（第二梯队）：
  
  - 新增 `createAspectAnalysis()`：沿一条线计算坡度 / 坡向，输出曲线并返回平均坡度、主导坡向；支持直接传 `positions` 或交互画线。
  - 新增 `createVisibilityPathAnalysis()`：沿路径做通视判定，可见段绿色、遮挡段红色，返回 `visible` / `firstBlockerIndex` / `visibleRatio`；支持 `observerHeight` / `targetHeight`。
  - 新增 `createMultiViewshedAnalysis()`：多观察点可视域叠加。支持 `observers` 批量传入（可给 `target` 瞄准，或按 `direction` / `pitch` / `distance` 摆姿势）；交互模式为「左键放置 → 移动鼠标瞄准 → 再次左键确认 → 下一击放下一个」，确认那一击不会误建新观察点，观察者默认离地 `eyeHeight`（1.7m），返回可 `addObserver` / `finish` / `remove` 的结果对象。
  - 新增 `createCutVolumeCompareAnalysis()`：按多个设计标高统计挖方 / 填方并绘制对比柱状图；支持直接传多边形 `positions` 或交互绘制。
  - 新增 `createBatchClipPlanAnalysis()`：多区域批量地形开挖，支持 `regions` 批量传入或交互绘制，返回统一 `remove()`。
  - 新增纯计算模块 `libs/analysis/terrainSurface.ts`（`computeSlopeAspect` / `computeVolumeCompare` / `isPointInPolygon` / `computeSightlineVisibility` 及图表数据整理），从 `cesium_dev_kit/analysis` 导出，可脱离 viewer 单测。
- 新增地形高度场的数据交换能力，挂在新子路径 `cesium_dev_kit/terrain`（纯计算，无 Cesium / Three 依赖，可脱离 viewer 单测）：
  
  - `heightFieldToGeoTIFF()` / `geoTIFFToHeightField()`：把高度场导出为单波段 Float32 GeoTIFF（小端、WGS84 地理配准），并可从 `.tif` 解码回来；可直接给 QGIS / GDAL 使用，或作为离线地形源。
  - `heightFieldToAsciiGrid()` / `asciiGridToHeightField()`：ESRI ASCII 格网（`.asc`）导出与回读。
  - `heightFieldToXyz()` / `xyzToHeightField()`：逐顶点 `lng lat height` 文本导出与回读。
  - `quantizeHeightField()` / `dequantizeHeightField()`：Int16 量化，把高度场从 4 字节/点压到 2 字节/点。
  - `diffHeightField()` / `applyHeightPatch()`：协同差量，只同步被改动的顶点（last-write-wins），替代整场传输。
  - `TerrainEdit.importHeightField()`：把解码后的高度场直接载入为可继续编辑的地形块（不要求快照 / 多边形结构）。
  
  输入与 `TerrainEdit.getHeightField()` 的返回值（`{ segments, bounds, base, current }`）结构兼容，无需转换即可复用。地形编辑演示页（保存 / 载入）同步支持 JSON / GeoTIFF / ASCII / XYZ 四种格式。
- 新增地形模板 `TerrainEdit.applyTemplate()`：一键套用常见工程造型，再拿笔刷微调。
  
  - `pit`（基坑）：下沉，可配 `depth` / `stepHeight`。
  - `mound`（土堆）：抬升，可配 `depth` / `stepHeight`。
  - `platform`（平台）：整平到 `targetHeight`（不传取内圈平均高度）。
  - `ramp`（坡道）：沿 `direction` 线性起坡，`startHeight` / `endHeight` 不传时按两侧地形自动取。
  
  纯计算实现 `applyTerrainTemplate()` 同时从 `cesium_dev_kit/terrain` 导出，可脱离 viewer 单测。模板会记入撤销历史；地形编辑演示页新增「基坑 / 土堆 / 平台 / 坡道」四个按钮。

### 修复（Fixed）

- 修复交互式分析的鼠标事件会层层叠加：
  
  `bindHandleEvent` 每次调用都会新建一个 `ScreenSpaceEventHandler`，且只在模块销毁时才清理，从不销毁上一次绑定的。因此重复点击同一个分析按钮（或连续启动两个交互式分析）后，一层 handler 叠一层——一次左键会同时触发多个回调，画出来的观察点 / 视域成倍冒出，像套娃一样。
  
  - `bindHandleEvent` 现在会把创建的 handler 返回给调用方（纯增量，原有忽略返回值的用法不受影响）。
  - `Analysis` 内部新增 `bindAnalysisEvent()`，重复绑定前先销毁上一层；`createVisualFieldAnalysis()`（可视域）与 `createMultiViewshedAnalysis()`（多观察点视域）已改用它，同一实例上始终只保留最后一层监听。
- 修复 `Analysis` 因缺少 `Math3d` / `Math2d` 混入导致的运行时报错。
  
  `Analysis` 的原型混入列表原为 `[Base, Draw, Plugin]`，但 `Draw` 自身依赖 `Math3d`（`getPositionDistance` / `getPositionsArea`）与 `Math2d`（`computeStar2d` 等）。`prototypeExtends` 的 `exeClone` 只拷贝父原型的 own 方法，且 `resolveScopedConstructor` 每次都会生成全新原型，因此 `Draw` 那份混入不会传递到 `Analysis`。
  
  表现为所有经 `drawLineGraphics` / `drawPolygonGraphics` 的分析（剖面、通视、环视、开挖、淹没、坡度、方量等）在首次点击时抛出 `TypeError: $this.getPositionDistance is not a function`。
  
  现将两处接线（`kit.ts` 的 `createKit` 与 `singleImport/Analysis.ts`）统一为 `[Base, Math3d, Math2d, Draw, Plugin]`，与 `Draw` 自身的 `[Base, Math3d, Math2d]` 对齐，并新增回归测试 `tests/analysisMixin.test.ts`。
- 修复地形编辑区「贴在地图上、不贴合地形」的问题 —— 旋转 / 翻滚 / 缩放都不会再和地图脱开。
  
  **根因有两层**
  
  1. 编辑块的基准面取自 `globe.getHeight()`（当前 LOD 的 renderedMesh），这个值随视角变化：
     同一块山地在不同视角下能差几十上百米，瓦片没精化时还会返回 `undefined` 或接近 0 的离谱高度。
     旧实现拿它当主数据源、缺失点还按 `0` 兜底，相机一动块体就跟着 LOD 变形，边缘垂下一整面
     「竖直幕布」。
  2. 即使高度对了，编辑块也只是一张独立的 three 网格：底下的 Cesium 原地形还在原高度上，
     两层地表叠在一起；而 three 内容默认不做深度测试，永远画在地形之上 —— 压低视角时前景山体
     挡不住它，整块就像一张贴片盖在山坡上。
  
  **修复**
  
  - 基准面改用与视角无关的 `sampleTerrainMostDetailed`（兜底 `sampleTerrain` 最高级别）：
    同一经纬度永远得到同一个高度，相机怎么转，块体的位置和形状都不变。
  - 采样值加合理性校验（`-1500` ~ `9000` m）+ 8 邻域中位数孤立尖峰剔除，再走邻域扩散补洞，
    不再用 `0` 兜底，避免「一个点掉到海平面 → 垂下一面千米幕布」。
  - 新增 `cutTerrain`（默认 `true`）：用 `globe.clippingPolygons` 把编辑区底下的 Cesium 原地形挖掉
    （内缩一圈，内缩量默认 `feather × 1.8`）。区域里只剩编辑块这一层地表，原地形不会再从块面里
    穿出来，挖出来的坑也不会被原地形盖住。`clear()` / `dispose()` / 切回手绘多边形时会把地形还回去。
  - **只替换真正编辑过的区域**（见文末最终方案）：没刷过的格网 alpha=0，three 网格透明，
    露出 Cesium 真实地球；只有刷动过的地方才显示网格，并且只挖掉那块区域底下的地形。
  - 多边形模式（手绘范围）仍保留「按当前渲染地形对齐块边界」：相机停稳后沿边界采样
    `globe.getHeight()`，把显示修正量向块内扩散，块面边缘和画面里的地形逐点重合。
  - 边缘羽化带宽度改为按 `feather`（米）换算，不再固定占整块 10%：2.4km 的地块原来是 240m 的
    半透明边，挖掉地形后那圈会透空，现在与裁剪内缩量对齐。
  - 影像贴图取到跨域瓦片时画布会被「污染」，上传后贴图变全黑（编辑区成一块黑斑）。现在会先探测，
    污染就退回顶点着色，不再出现黑块。
  - 新增 `hideWhenUnderground`（默认 `true`）：相机钻到编辑面以下时隐藏 three 网格，
    与 Cesium 单面地形表现一致，避免像一张悬空的毯子。
  
  **新增 / 变化的选项**
  
  - `cutTerrain`（新增，默认 `true`）：是否挖掉编辑区底下的 Cesium 原地形；需要 WebGL2，不支持时自动跳过。
  - `cutInset`（新增）：裁剪多边形内缩距离（米），默认取 `feather × 1.8`。
  - `followTerrain`（新增，默认 `true`）：块面边缘是否跟随当前渲染地形自动对齐；只修正显示高度，不改块体基准面。
  - `followInterval`（新增，默认 `200ms`）：边缘对齐的重算间隔；只在相机停稳后重算。
  - `hideWhenUnderground`（新增，默认 `true`）：相机到地表以下时隐藏编辑块。
  - `skirtDepth` 默认值 `28` → `0`：默认**不生成裙边**，传 `> 0` 时才保留侧壁。
  
  **集成要求（重要）**：要让编辑块被前景地形正确遮挡，viewer 需要能和 three 共享深度 ——
  `orderIndependentTranslucency: false`、`msaaSamples: 1`、`contextOptions.webgl.antialias: false`
  （抗锯齿可用 FXAA 后处理补回）。否则会打一条控制台提示，块面仍会盖住前景地形。
  演示页已按这套配置改好。
  
  **代价**：重建区域每次都要做一次与视角无关的地形采样（160 段约 2~5s，旧实现遍历
  `getHeight` 同样要 ~8s 且会阻塞主线程），进度提示文案不变。
  
  ---
  
  ## 追加修复：笔刷与鼠标偏移、坑沿「竖直幕布」
  
  上一轮修完之后还剩两个问题：笔刷圈和光标对不上（实测偏 129px），以及编辑区域看着
  像一块贴片浮在地形上 —— 剖开高度场才发现坑沿是一面一格高的**竖直墙**。
  
  **笔刷 / 光标偏移**
  
  根因是从「上一次的地形交点」出发做牛顿迭代，收敛判据用的是**高度差**。平缓视线下
  1 m 的高度差能对应几百米的水平距离，判据一满足，屏幕位置早就跑偏了。改成沿射线
  行进 + 二分求根（区间由编辑块包围球裁剪），三个采样点的误差降到 **0 px**。
  `_pickLngLat` 先求编辑面交点，未命中再回落到 `globe.pick`。
  
  **坑沿竖直幕布（本轮的主要根因）**
  
  三个独立缺陷叠在一起：
  
  1. `applyBrush` 每格写的是 `h + (target - h) * w`。这个式子的不动点是 `target`，
     只要 `w > 0`，同一处反复落笔整圈都会指数收敛到目标标高 —— **连本该渐隐到自然地面
     的过渡带也被一起吃掉**。收完之后边缘只剩一格高的断崖：实测距笔心 134m 还是坑底
     1080，151m 就是原地面 1230，150m 的高差全压在 17m 的一格里。
  2. 过渡带宽度按「**笔心**的原始高度与目标之差」算。深挖时笔心本来就贴着目标
     （一笔只降一级），圈边却还高出一百多米，于是坡宽只算出二十几米，把一两百米落差
     硬塞进最后一格。
  3. 塌方坡想按安息角把坡摊开，但圈内已经没有空间，只能把高差一路推到笔刷边界，
     在圈边留下断崖（实测坑沿被多削 65m，边界高差反而涨到 102m）。
  
  对应修法：
  
  - 写入改为以**原始地面** `base` 为参考系：`shaped = base + (target - base) * w`，
    再加一钳 `挖 → min(h, max(next, shaped))` / `填 → max(h, min(next, shaped))`。
    `shaped` 于是成为每格的地板（挖）/ 天花板（填）：渐隐按 `w` **永久保留**（重复落笔幂等），
    重叠区域又取「最深处」，拖出来的沟底依然是平的。每笔降一级的手感不变
    （`target` 仍按当前高度重算）。
  - 坡宽改用**圈内最大落差**（扫一遍 `base`）而不是笔心落差；系数取 0.9，
    让平台保持大半个圈，坡面交给后续处理。
  - 挖方不再走塌方坡（抬升保留）。填充的 `maxDrop` 不变，堆土仍有自然坡脚。
  - `padLimit` 只拦「往上垫」这一侧：往下压只是挖土，挖多深都不会悬空。
    早先不分方向地拦 `|target - h|`，坑心比目标高 111.8m、上限正好 108m，
    坑心被整片跳过，只剩塌方坡一格格削出来的同心台阶。
  - 边界噪声改成**降频**而非减幅：波长 0.55R → 0.9R，并让噪声按比例缩放整个轮廓
    （平台边 + 过渡带一起动）。之前只削最外圈，平台边被 `coreR = 0.9R` 锁死，坑口永远是圆。
  - 坑壁岩土着色改用高度场相邻高差判陡（`slope = maxStep / cellM`），不再用顶点法线 ——
    法线被平均后整面墙只有几十个顶点过门槛。
  
  **效果**（150m 笔刷、150m 落差山坡、同一处按住 90 笔）
  
  | | 修前 | 修后 |
  |---|---|---|
  | 圈边一格内的高差 | 102 m | 24 m（其中 14m 是山体自然坡度）|
  | 圈外改动 | 0 | 0 |
  | 坑壁剖面 | 1080 平底 → 一格跳到 1230 | 1080 → 1085 → 1102 → 1124 → 1151 → 1183 → 1220 → 1244 |
  
  **破坏性变更**：`applyBrush` 的写入语义由「向目标收敛」变为「向 `base` 定出的
  最终形状单调推进」。重复落笔不会再把过渡带吃没；需要继续加深时由调用方重算 `target`
  （`TerrainEdit` 的笔画正是这么做的）。
  
  ---
  
  **修复（最终方案）：编辑区域掩膜 + 按编辑范围动态裁剪**
  
  - **未编辑区域完全透明**：新增顶点属性 `aEdit`，按格网与原始高度的差值生成掩膜。
    没被刷动过的地方 `aEdit = 0`，材质开 `alphaTest` 直接丢弃这些片元——
    既不画颜色也不写深度，Cesium 的真实地球原样显示。整个编辑区在没动过之前**完全不可见**。
  - **只显示编辑范围**：刷动后取编辑过格网的包围盒，向外扩 `EDIT_PAD_CELLS = 3` 格、
    再渐隐 `EDIT_FADE_CELLS = 3` 格。掩膜在裁剪矩形内保持 1、矩形外渐隐，
    所以不会在矩形角上透出裁剪洞。
  - **按编辑范围动态裁剪地形**：`cutTerrain` 不再固定挖整块，而是只挖「编辑范围 + 3 格」
    底下的 Cesium 地形；裁剪边落在未编辑的原始地面上，和周围地形同高。
    `undo()` / `clear()` / 切回手绘模式时自动把地形还回去。
  - **等高线也只画在编辑范围附近**：未编辑时整块不画，避免在真实地球上留下一圈矩形线框。
  - **默认关闭裙边**：`skirtDepth` 默认 `0`，不再生成土色侧壁。
  - **去掉整体下沉**：`settle` 默认 `0`。
  - **明暗只作用于编辑过的顶点**：未编辑顶点保持 `shade = 1`，只有刷动过的坡面才压暗提亮。
  - 多边形（手绘）模式保持原行为：圈定的范围本身就是要显示/编辑的区域；
    该模式仍用 `followTerrain` 沿边界对齐当前渲染地形。
  
  **可见的行为变化**
  
  - 进入页面时看到的就是真实地球，编辑区不再是预先铺好的一块贴片；
  - 只有刷过的地方才「长」出 three 网格，并且只挖掉那块地方的地形；
  - 编辑范围外的一圈保持真实地球的影像、颜色和地形高度，颜色/高度台阶随之消失。
  
  **实测**（160 段、2.4km 见方、本地地形服务）
  
  | | 修前 | 修后 |
  |---|---|---|
  | 未编辑时的编辑区 | 整块贴图，颜色/高度与周围不同 | 完全透明，真实地球原样显示 |
  | 编辑区边界 | 2.4km 矩形硬边 + 褐色裙边 | 只有编辑范围附近可见，向外渐隐 |
  | 地形裁剪 | 固定挖整块 | 只挖编辑范围（+3 格），撤销即恢复 |
  | 未编辑块面的明暗 | 比周围暗约 16% | 与周围影像一致（shade = 1） |
  | 拾取 / 笔刷偏移 | — | 0~1 px |

## 1.4.0 - 2026-11-25

### 新增 / 变更（Added / Changed）

- 新增多个子路径模块与空间分析能力：
  
  - 新增 `cesium_dev_kit/history`：通用撤销 / 重做栈 `CommandHistory`（`execute` / `record` / `undo` / `redo` / `subscribe`，支持 `maxSize` 与撤销失败回滚）。
  - 新增 `cesium_dev_kit/annotation`：标注数据模型 `AnnotationStore`（增删改、撤销重做、JSON 导入导出）与 Cesium 绑定层 `AnnotationLayer`（把标注同步为 entity，删除 / 变更时彻底清理 handler 与 tooltip）。
  - 新增 `cesium_dev_kit/web-components`：框架无关的 `<cesium-draw-toolbar>` 自定义元素与 `defineDrawToolbar` / `bindDrawToolbar`，对 SSR 安全。
  - 新增 `cesium_dev_kit/plot`：标绘序列化 `PlotStore` + `PlotLayer`，并重新导出 `AttackArrow` / `PincerArrow` / `StraightArrow`。
  - `Analysis` 新增 `createProfileAnalysis()`（剖面分析）：沿一条线采样地形，输出高程剖面图与统计（最高 / 最低 / 平均 / 累计爬升下降）；纯计算部分 `computeProfileStats` / `buildProfileChartData` / `interpolateLngLat` 从 `cesium_dev_kit/analysis` 导出。
  - 修复标绘 `createByData()` 从数据还原时 `objId` 未生成、entity 无法被追踪的问题。
- 新增框架适配层：
  
  - 新增 `cesium_dev_kit/vue`：Vue 3 组合式 API `useCesiumKit` / `provideCesiumKit` / `useCesiumKitShared`，把 kit 的创建 / 销毁接到组件生命周期上。
  - 新增 `cesium_dev_kit/react`：React Hook `useCesiumKit` 与 `CesiumKitContext` / `CesiumKitProvider` / `useCesiumKitShared`，挂载创建、卸载自动 `dispose()`。
  - `vue` / `react` 均为可选 peer 依赖，不用对应框架完全不受影响。

### 修复（Fixed）

- 修复文档中按需引入的错误示例，将singleImport与createKit初始化走统一逻辑。
- 工程化与文档：
  
  - 测试体系迁移到 Vitest（`npm test`），旧断言脚本改名为 `tests/*.legacy.ts`；新增 `CommandHistory` / `AnnotationStore` / `PlotStore` / 剖面计算 / 工具条解析等单测。
  - 新增 Playwright 文档站冒烟测试（`test:e2e`）与覆盖率（`test:coverage`）。
  - 新增 Cesium 版本矩阵 CI（1.105 / 1.122 / latest）与 E2E 工作流。
  - 新增英文文档站（`README.en.US.md` + `typedoc.en.json`）与版本化文档（`versions.json` + `scripts/archive-version.mjs`）。
  - 库与演示站拆分为两个 tsc 程序（`tsconfig.lib.json`），避免 Vue JSX 与 React 类型声明冲突。

## 1.3.0 - 2026-11-23

### 新增 / 变更（Added / Changed）

- `threeJs.initThree()` 新增 `fusion: 'single-context'`：Three.js 不再叠一张独立 canvas，而是复用 Cesium 的 canvas 与 WebGL 上下文，直接画进 Cesium 的帧里，从根本上消除双 canvas 方案的深度冲突、坐标漂移与合成开销。
  
  - **新增 `fusion` / `depth` / `precision` 三个可选参数**。不传 `fusion`（默认 `'overlay'`）时行为与 1.2.x 完全一致，仍是双 canvas 叠加，旧代码不用改一行。融合模式开启后，Three.js 的绘制挂在 `scene.postRender`，与 Cesium 共用真实深度缓冲（`depth: 'canvas-blit'` 默认开启）：物体既能被地形遮挡，也能遮挡地形。`precision: 'double'` 在 float64 中合成「视图矩阵 × 场景→ECEF」只降一次精度，并逐元素复制 `frustum.projectionMatrix`（保住 near/far、offscreen offset、DPR），贴地物体随相机移动不再上下漂浮。
  - **新增 `getFusionStatus()`**：返回当前视锥数量、是否对数深度、MSAA 采样数、深度来源等诊断信息，用来排查「遮挡没生效」到底卡在哪一环。
  - **融合模式会自动收敛两处场景参数**：把 `scene.logarithmicDepthFarToNearRatio` 抬到单视锥（多视锥会在帧中执行 `clearDepth`，帧末只剩最近一段的深度，会漏遮挡；单段在日志深度下无精度损失），并跳过原来用于「伪造遮挡」的 ECEF 模拟球（`sphere` / `sphere3` 不再创建）。
  - **失败降级而不是花屏**：开启 OIT 时深度不在可搬运的 FBO 上、MSAA 下 `blitFramebuffer` 失败，都会自动退回「仅共享上下文」并在控制台说明原因，不会把 Cesium 画面弄花；后者可设 `scene.msaaSamples = 1` 规避。
  
  此外修正一处类型声明：
  
  - **`Control.definedMouseEvent()` 的声明改为对象参数 `{ targetEntity, ctrlFlag }`**。运行时自 1.2.x 起就已是对象参数，旧声明与实现不符；按旧声明写的 `definedMouseEvent(entity, flag)` 实际从未生效（拖拽会静默不响应），升级后按新声明改写即可。
  - **类型收窄**：`Base` / `Draw` / `PassEffect` / `Graphics` / `Math3d` / `Plot` 等模块把大量 `any` 换成精确的 Cesium 类型。`strict` 工程升级后可能出现新的类型报错，属于预期内的收窄，按提示补齐即可，运行时不受影响。

## 1.2.1 - 2026-11-22

### 修复（Fixed）
- **笔刷圈外的地形不再被改动**：`applyBrush` 的塌方坡（`relaxTalus`）以前按「深度 ÷ tan(安息角)」往外铺、上限 3 倍半径，小半径笔刷（如 30m）会把圈外近百米的地形一起削平。现在 `radius` 是硬边界：塌方坡只铺在圈内，边缘噪声也只往圈内揉。`radius` 的文档同步改为「圈外不会被这一笔改动」。
- **地形笔刷的落笔点跟随指针**：`_pickLngLat` 原来只和 Cesium 的原始地形（`globe.pick`）求交；编辑区是叠在上面的 three 网格，挖下去以后射线先命中原始地表，落笔点和笔刷圈会比指针偏出一大截（坑越深偏得越远，视频里能偏出上百像素）。现在命中后再沿射线与「编辑后的高度场」迭代求交，笔刷圈始终落在指针下方的编辑面上。
- **陡壁贴图不再被竖向拉伸**：地表贴图原来只按经纬度做平面投影，挖深或堆高后立面接近垂直，同一个像元被摊到整条坡面上，看起来是一条条竖纹。现在 `_updateSurfaceUVs` 按坡面弧长重算 UV（只补「弧长 − 水平投影」的差值，缓坡 / 平台不受影响），立面纹理按 1:1 尺度铺开；接缝留在坑底 / 平台内侧的硬折边上，坑口与原地形仍然对齐。近垂直立面（约 49°~64°）会淡出弧长展开，交给岩土材质，避免竖直面上法线抖动把纹理折成锯齿。

### 变更（Changed）
- **程序化岩土材质改为默认开启**：陡壁上的卫星影像是平面俯视图，无论怎么投影都容易发虚 / 折叠；现在默认按「坡度 + 挖填深度」在影像上叠一层 3D 噪声岩土，近垂直立面看起来像真实土石断面，缓坡仍以影像为主。需要完全保留影像时调用 `setCutSurfaceEnabled(false)` 或 `setArea({ cutSurface: false })`。

## 1.2.0 - 2026-11-21

### 新增（Added）
- 地形编辑新增**数据导出 / 载入**，用来保存编辑结果并支持二次编辑：
  - `exportData()` 返回一份可直接 `JSON.stringify` 的数据包（`TerrainEditSnapshot`）：多边形、格网参数、**原始与编辑后两份高度场**、水面 / 等高线 / 贴图状态、笔刷参数与土方统计。高度用 `base64(Float32 小端)`（`packHeights`）编码，往返逐位无损，反复存读不会漂移；`segments = 160` 时约 277KB（base64 后），gzip 约 180KB；需要更小就降 `segments` 或自行量化。
  - `importData(snapshot)` 免采样直接复原：不依赖地形服务，换设备 / 原地形数据变了也能一模一样地恢复，载入后笔刷、撤销、统计、水面、贴图照常工作。数据校验失败（非本模块数据、版本不符、base64 损坏、长度或范围不匹配）抛 `INVALID_ARGUMENT`，不会渲染错位地形。
  - `getHeightField()` 返回 `Float32Array` 副本（`base` / `current`），差值为每点挖填量，便于直接做坡度分析或转自己的格网格式。
  - 新增纯算法层 `libs/terrain/terrainData.ts` 与单测 `tests/terrainData.test.ts`（无损往返、损坏数据、范围错位、`fillHoles` 一致性）。
  - 不做内置 `save()` 写文件的原因：数据落到哪儿（后端 / localStorage / 对象存储 / GIS 文件）是业务决定，库只负责产出结构稳定、可序列化的数据；示例页的「保存数据」就是拿 `exportData()` 自己做下载。

### 变更（Changed）
- **地形笔刷内核重写：从「按权重减量」改成「目标标高平台」**。以前每笔按 `w × maxDelta` 逐次减，一阶导永远连续，刷出来只是原曲面整体压低一点的缩放版 —— 这才是「模糊、不像地形」的根因，换贴图和加开关都补不回来。现在每次落笔把笔刷核心（默认占半径 0.9）**压到同一个绝对标高**，核心到外沿只留一圈宽度跟着台阶落差走的窄过渡带（`BRUSH_WALL_PER_STEP`），不用 `smoothstep`（两端零斜率会把坑底和坑沿都抹圆）；超过 34° 安息角的壁由 `relaxTalus` 限坡侵蚀成一圈直的塌方坡。于是单笔就是「平底 + 直壁 + 两道硬坡折」。实测斜坡上 281 个平台顶点高度极差 0、全部落在目标标高；按住 12 级后 101m 处出现清晰坡折。
- **整条笔画锁定目标标高**：`beginStroke()` 按第一笔落笔处对齐到台阶标高，拖动时沿途所有落笔共用它（`applyBrush` 也支持显式 `targetHeight`）；只有指针停住不动时，喷洒定时器每拍把锁定标高再推进一级。于是「拖动 = 平底平台」「按住 = 一层层往下掉」两种手感都成立。实测沿缓坡拖 6 笔锁同一标高，沟底 21 点极差 0。
- **默认参数收敛，示例页不再靠开关规避劣质效果**：`strength` 默认 1（小于 1 坑底永远压不平）、`hardness` 默认 0.9、`roughness` 默认 0.28（只轻微揉边界，不再承担「让笔迹显形」）；程序化岩土材质默认关闭 —— 立面只有几米宽，影像几乎不被拉伸，台阶层次改由几何坡折 + 不依赖开关的方向性明暗（迎光/背光）表现。示例页删掉「笔刷强度」「边缘棱角」「开挖面岩土」三个控件，只留笔刷半径、台阶落差、目标高程与两个显示选项；`setCutSurfaceEnabled()` / `setArea({ cutSurface })` / `roughness` 保留为高级 API。
- 喷洒节拍由 **80ms 放缓到 140ms**：现在每拍推进一级台阶而不是连续磨高度，太快会把层次糊成一片。`maxDelta` 的语义由「单次施加强度」改为「一级台阶的落差」（默认 3m）。

### 修复（Fixed）
- 修复 `setArea()` 之后改用 `setPolygon()` 时**范围边框不显示**：`_areaMode` 一直留在 `true`，而边框渲染会因区域模式直接跳过。现在 `setPolygon()` 会把范围重新标记为「手绘」，`_renderBoundary()` 也会先拆掉旧边框再决定是否重画；`setArea()` 在内部调用完 `setPolygon()` 后再标回区域模式。

## 1.1.24 - 2026-11-21

### 新增（Added）
- 示例页新增**源码面板**：每个 Demo 右下角多了一个 `</>` 图标，点开即在右侧展开与窗口等高的代码抽屉，顶部按目录展示当前示例的文件路径（如 `src/views/example/terrain/terrainEdit.vue`）、语言与行数，正文带行号与语法高亮（关键字、方法名、类名、变量、字符串、数字、注释分色），并支持一键复制全文；面板宽度可拖拽、`Esc` 关闭，首页 / 系统管理等非示例页面不显示入口。源码通过 `import.meta.glob('src/views/example/**/*.vue', { as: 'raw' })` 收集，新增示例无需维护映射表。
- 新增 **`TerrainEdit`（地形笔刷）** 模块：`setArea()` 就地铺一块可编辑区域后，**按住左键拖动即可连续涂抹**（下沉 / 抬升 / 整平 / 平滑，笔刷半径、强度、单笔高度、硬边均可调），实时改地形并即时重绘；同时保留多边形框选 + 一次成型的 `setPolygon()` + `apply()` 用法（塌陷/堆高/平整/平滑、台阶量化、坑底水面、土方统计）。`createKit()` 返回值新增 `terrainEdit` 字段，也可 `new TerrainEdit(viewer)` 单独使用。
  为了让编辑区「不像贴片」：地表直接向当前影像图层取瓦片拼成纹理贴到网格上（`buildImageryTexture`），保留原卫星影像；等高线改为 marching squares 按固定等高距生成（缓坡稀疏、陡坡密集）并随涂抹实时重画；编辑区边缘用 `alphaMap` 羽化进原地表，羽化带按像素距离叠加低频扰动，避免四条边是笔直的「贴片线」。
  由于 Cesium 的 `terrainProvider` 只读，实现方式为「先采样真实地形高度，再用 Three.js 局部规则格网覆盖多边形范围」，因此不污染全局地形，可随时 `undo()` / `clear()` 还原，也不影响范围外的地表。
- 新增纯算法层 `libs/terrain/terrainGrid.ts`：规则格网构建、到边界距离加权形变扩散（`smoothstep` 羽化）、台阶量化、多边形耳切三角剖分、土方量与顶点着色；不依赖 Cesium / Three，可独立单测与复用。
- 新增配套示例 `src/views/example/terrain/terrainEdit.vue`（菜单「地形编辑 → 地形开挖（塌陷/台阶/水面）」），含绘制范围、示例范围、模式/深度/台阶/水位调节、执行与撤销、统计面板。
- 新增单测 `tests/terrainGrid.test.ts`：覆盖点在多边形、面积误差、正负距离、格网 `stride`/`inside`/`weight`、四种形变模式、台阶量化不超过设定深度、挖填方统计、三角剖分与顶点去重。
- GitHub Pages 站点同时托管**在线 Demo**：文档在根路径、示例站发布在 `/demo/`，文档页顶部与侧边栏新增「在线 Demo」入口；演示站支持 `?auto=1` 用内置模拟账号直达，不再先落在登录页。
- 新增 `npm run build:demo:pages`：把示例站构建到 `docs/demo/`（`base: './'`，可直接挂在任意子路径下）。
- 新增 `cesium_dev_kit/default-static` 子路径，导出 `defaultStatic`、`createDefaultStatic()`、`DEFAULT_STATIC_BASE`：未显式传入 `defaultStatic` 时库内自动回退到默认 CDN，避免默认图片静默 404；支持一行代码切换到自有 CDN 或相对路径自托管。
- 发布现代化库产物：ESM（`*.mjs`）、CJS（`*.cjs`）、类型声明（`.d.ts` / `.d.mts`）与 sourcemap。
- `package.json` 增加 `main` / `module` / `types` / `exports` / `typesVersions` / `files` / `sideEffects`，支持按需引入子路径：`cesium_dev_kit/graphics`、`/primitive`、`/analysis` 等。
- 新增 `tsup.config.ts` 与 `npm run build:lib`，每个子路径入口自包含，避免 `graphics` 连带引入 `echarts` / `dat.gui`。
- 新增 `dispose()`：`initCesium` 与 `singleImport` 各模块均可释放由 kit 自己创建的 viewer；外部传入的 viewer 不会被销毁。
- 新增 `scripts/check-exports.mjs` 与 CI 校验，防止 `package.json` 导出路径与构建产物不一致。
- CI 升级为 Node 20/22/24 矩阵，并加入单测、类型检查、库构建、导出校验和 demo 构建。

### 变更（Changed）
- 地形笔刷的**地表贴图分辨率按范围自适应**：2400m 范围由 2048（约 1.2m/像素）提到 3072（约 0.8m/像素），超大范围给到 4096 / 256 张瓦片，并让画布分辨率与瓦片原生分辨率对齐；同时把 mipmap 与各向异性过滤开到显卡上限，斜视角不再糊成一片。
- 地形笔刷交互改为**「按住左键不放就持续开挖 / 抬高」**：指针停住不动由固定节拍逐级下挖，松开左键立即停止；移动时**按走过的地面距离**施加（每 `radius × 0.1` 刷一次），涂抹密度只与路程有关，快拖慢拖深浅一致。
- CI 矩阵收敛为 **Node 20 / 22 / 24**，移除已停止维护的 18.x；`Release` 与 `Docs` 工作流统一使用 Node 24（自带 npm 11，可直接启用 Trusted Publishing）。
- `package-lock.json` 纳入版本管理，三个工作流的安装步骤由 `npm install` 改为 `npm ci`，构建可复现、不再因依赖浮动而出现「本地能跑、CI 挂掉」；`.gitignore` 不再忽略 lockfile（仅挡 `pnpm-lock.yaml` / `yarn.lock`）。
- **（破坏性）** 移除库内置的 Cesium Ion token。请通过 `extraConfig.AccessToken` 传入，或在应用入口设置 `Cesium.Ion.defaultAccessToken`。
- 运行依赖降为可选 peer 依赖：`dat.gui`、`echarts`、`libgif` 已移入 `peerDependencies` 并标记 `optional`，仅在用到控制面板 / 坡度剖面图 / GIF 导出时需安装；Vue / Element Plus / axios / OpenLayers 等演示站依赖移至 `devDependencies`。
- `dat.gui`、`echarts`、`libgif` 改为惰性 `import()` 加载：根入口 `import 'cesium_dev_kit'` 在 Node / SSR 环境不再因 `window` / `document` 未定义而报错。
- `three` 标记为可选 peer 依赖（`peerDependenciesMeta.three.optional = true`），只在 Three.js 集成场景需要安装。
- 高德/谷歌/百度影像的 7 个 `http://` 瓦片地址改为 `https://`，避免 HTTPS 站点混合内容被拦截。
- `cesium` 与 `three` 由 `dependencies` 调整为 `peerDependencies`，避免使用方重复打包、版本冲突。
- 放宽 `engines`：`node` 由 `==16.0.0` 调整为 `>=16.0.0`，`npm` 由 `==8.19.4` 调整为 `>=8.0.0`。
- `package.json` 补充 `description`、`keywords`、`repository`、`homepage`、`bugs` 等元数据，提升 npm 可发现性。

### 修复（Fixed）
- 修复**挖深之后坑壁糊成一片、越挖越不像**：地表贴图是按经纬度平面投影取样的，坡面越陡被拉得越长（拉伸比 = `sqrt(1 + 坡度²)`）。实测挖到 480m 深、坑口半径只有 150m 时，坑壁接近垂直，影像被拉长十几倍，整面墙成了一团放射状色带——这不是分辨率不够，把贴图提到 8192 也治不了，因为要摊薄的是同一批像素。现在按「坡度 + 挖填深度」把这类坡面渐变成程序化岩土（三维噪声 + 层理 + 碎屑凹凸，用 `fwidth` 做距离淡出避免远处变成毛毡），影像只在缓坡与未改动的地表保留。（后续笔刷改为「目标标高平台」模型后，立面只剩几米宽，投影拉伸自然消失，这项程序化岩土已降级为默认关闭的高级选项。）
- 修复**下沉后坑底「顶出一块原地面」，看起来像叠加层被戳穿**：手绘范围一旦折返/自交，射线法的奇偶规则会把交点旁的一小块判成「区域外」，这块在格网里既没有面、笔刷也刷不到，于是它一直停在原始高度，周围挖下去之后就成了一块顶着原地面的孤岛。现在 `buildTerrainGrid` 默认做一次「从格网边界洪水填充」把被包住的内部空洞补成实心（补出来的点按内圈处理、给满权重、参与高度采样与笔刷），`setPolygon()` / `setArea()` 新增 `fillHoles` 开关（默认 `true`，需要镂空时显式关掉）。单测覆盖：`fillHoles: false` 复现空洞（`inside = 0`），默认情况下洞心被填平且能被笔刷挖动。
- 修复**一笔涂抹被重复叠加**：按住左键拖动时 `strokeAt()` 会被调用几十上百次，同一顶点只要还在笔刷范围内就每次再减一个 `maxDelta`，实测拖三趟能把中心点挖到 **376m** 深，坑壁近乎垂直、贴图被拉成竖条，从斜角看就像坑底「脱离」了地面。现在移动时按路程节流（`strokeBase` + 可选 `strokeLimit` 仍可用于限制单笔总深度，默认 0 不限制）。
- 修复笔刷**「按了没反应」**：此前把「一整笔的总量」压成了「单次施加」的量级，拖一整笔和单击一样深（实测均为 12m）。现在按住即持续累加，实测按住 1.5 秒下沉约 43m、抬升约 15m。
- 修复指针**滑出地形后定时器仍在旧位置继续挖**：`MOUSE_MOVE` 里拾取不到地表时直接 `return`，没更新「最后移动时间」，于是被判定为静止。现在只要指针真的动过就先记账，拾取不到则停掉持续施加。
- 修复 `level` 模式**第二次落笔沿用上一笔目标高度**、看起来像整平失效：自动推断出的 `targetHeight` 现在只在本次笔画内有效，`endStroke()` / `clear()` 时清掉，外部显式传入的目标高度不受影响。
- 修复 `enableBrush(false)` **关不掉笔刷**：原先只把开关置 false，`ScreenSpaceEventHandler` 从未销毁，左键拖地图时仍在落笔；现在关闭时会 `destroy()` 掉涂抹事件、把未结束的一笔 `endStroke()` 收尾并移除笔刷光标。
- 修复关闭笔刷后**左键拖不动地图**：Cesium 的 `rotateEventTypes` 默认是单个枚举值 `0`（不是数组），原先用 `if (prev.rotateEventTypes)` 判断为假而跳过恢复，左键就一直被留在笔刷上；改为统一按数组存取，并在恢复后兜底确保左键回到旋转事件里。`enableBrush` 也改为幂等，重复开启不会覆盖已保存的相机配置。
- 修复 Three 与 Cesium 合成时编辑区「随镜头上下浮动」：`ThreeScene.update()` 原顺序是先取相机矩阵再渲染 Cesium，导致 Three 永远用上一帧的矩阵，相机一动贴地内容就整体漂移；改为 `renderCesium() → updateCameraMatrix() → renderThree()` 后，拖拽/缩放实测逐帧误差 0 像素。
- 修复画完地形后坑体「看着是平的」：涂抹只改高度，法线重算后顶点色里的明暗仍是旧的；现在从 `_baseColors` 底色按新法线重烘一次（顶点色是破坏性相乘，不能在上次结果上叠加）。
- 修复 Demo 链接失效：`benpaodehenji.com` 域名已过期，README、文档导航（原 “Demo” 项）与首页全部改指 GitHub Pages 上的 `/demo/`。
- 修复 `getDfSt()` 在目标字段不存在时返回 `baseService + undefined` 的问题；绝对地址、`data:` URI 和站点根路径不再被错误拼接 `baseService`。
- 修复 README 示例中泄漏的真实天地图 token、失效的 `/src/views/...` 绝对路径、不存在的 `sceneMang` 字段，以及 `http://` 瓦片地址。
- `package.json` 的 `files` 改为包含整个 `dist`，修复 sourcemap 与 `.d.mts` 实际未发布的问题。
- CI 与 CHANGELOG 对齐：改为 Node 20/22/24 矩阵，执行 `typecheck`、`test`、`build:lib`、`check:exports`、`npm pack --dry-run`，移除 `strict-ssl false` 与不安全的 http registry 配置。
- 修正原型混入时使用 `instance.constructor` 作为 `Reflect.construct` newTarget 的问题：旧模块的 `X.prototype = { ... }` 会继承 `Object.prototype.constructor`，导致临时实例原型错误、`this._installXxx is not a function`。
- 修复 `Plugin.ts` 中 `setTimeout` 回调参数隐式 `any`，使 `tsup --dts` 可以正常生成类型声明。
- 修复 `dragDialog.ts`、`localstorage.ts` 的类型错误，`npm run typecheck` 现已通过。
- 移除 `package.json` 中的自我依赖 `cesium_dev_kit`。
- `Primitive` 模块 XyzAxisPrimitive `remove()` 中 `this._handler.distory()` 拼写错误修正为 `destroy()`。
- `Math3d.getPositionsAngle()` 中 `"heading "`（尾部多一个空格）修正为 `"heading"`，使偏航角分支真正生效。
- `Math2d.getFactorial2d()` 移除永远不命中的 `switch` 死分支，直接按阶乘计算（行为不变）。
- `Math2d.isClockWise` 此前只在接口声明、未实现，现补为 `isClockWise2d` 的别名（`getBisectorNormals2d` 调用处修复）。
- `Analysis` 方量分析中 `new Cesium.PolygonGeometry.fromPositions(...)` 误加 `new`（会抛 “not a constructor”）修正为直接调用。
- `Analysis` 坡度分析中 `appendChild(el, "dark", {...})` 多余参数移除。

### 重构（Refactor）
- `Math2d`、`Math3d` 由「构造函数 + 原型赋值 + `as unknown as` 强转」重构为真正的 ES6 `class`（保留 `XxxInstance` / `XxxConstructor` 类型别名兼容旧引用）。
- 新增 `mixinPrototype(target, source)` 工具（`libs/Base.ts`），替代 `X.prototype = { ...X.prototype, ...Base.prototype }` 原型重写。
- `indexOld.ts` / `singleImport/Base.ts` 的 `exeClone` 由 `Object.keys` 改为 `Object.getOwnPropertyNames`（兼容 class 的非枚举方法）。
- 消除模块级全局状态：核心模块的 Cesium/dfSt 与拖拽等交互状态改为按实例隔离的闭包，新增 createScopedConstructor 包装器，多 viewer 并存互不覆盖。
- 标绘（plot）模块的 BasePlot / AttackArrow / StraightArrow / PincerArrow 也改为按实例隔离的 Cesium（`this._Cesium`），每个箭头实例使用各自传入的 `cesiumGlobal`；Sensor 入口移除冗余的模块级 `let Cesium`，直接使用 `cesiumGlobal` 参数。

### 测试（Tests）
- 新增基于 `tsx` + Node 内置 `assert` 的单元测试，覆盖纯几何模块 `plot/plotUtil` 与 `Math2d`（无 Cesium 依赖）。
- `package.json` 新增 `test` 脚本与 `tsx` 开发依赖。

### 类型（Types）
- 修正公开 API 拼写并提供向后兼容别名（旧名标记 `@deprecated`）：`bindHandelEvent` → `bindHandleEvent`、`getHandelPosition` → `getHandlePosition`、`cluserColors( Type )` → `clusterColors( Type )`、`barLableType` → `barLabelType`。聚合图层同时兼容 `clusterColors` 与旧的 `cluserColors`。
- 为 `cesiumPluginsExtends` 下所有模块补齐 `XxxInstance` / `XxxConstructor` 接口与各方法 options 类型，消除约 1600 处 `any`。
- 集中 Cesium 类型引用：各模块不再各自 `import 'cesium'`，统一通过 `cesiumGlobal` 传入的 Cesium 对象，`CesiumGlobal` / `Viewer` 等类型由 `libs/Base.ts` 统一导出。

## 1.1.23

- 历史版本。详见 [GitHub releases](https://github.com/dengxiaoning/cesium_dev_kit/releases)。
