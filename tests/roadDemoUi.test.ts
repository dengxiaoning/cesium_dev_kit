import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const ROOT = resolve(__dirname, '..')
const PAGES = [
  'src/views/example/tools/road/index.vue',
  'src/views/example/tools/road-terrain/index.vue'
]

describe('Road 示例页 UI（Step 4）', () => {
  for (const file of PAGES) {
    describe(file, () => {
      const source = readFileSync(resolve(ROOT, file), 'utf8')

      it('script 使用 lang="ts"', () => {
        expect(source).toContain('<script lang="ts">')
      })

      it('贴地下拉包含「贴模型表面」(model) 选项', () => {
        expect(source).toContain('贴模型表面')
        expect(source).toMatch(/value="model"/)
      })

      it('提供道路融合开关并调用 beginMerge / exitMerge', () => {
        expect(source).toContain('道路融合')
        expect(source).toContain('beginMerge')
        expect(source).toContain('exitMerge')
        expect(source).toContain('mergeMode')
      })

      it('选择目标道路后先识别并确认，再调用 mergeRoad', () => {
        expect(source).toContain('detectRoadMerge')
        expect(source).toContain('previewMergeTarget')
        expect(source).toContain('confirmPendingMerge')
        expect(source).toContain('确认融合')
        expect(source).toContain('mergeRoad(')
      })

      it('提供融合关系展示与「取消融合」操作，调用 unmergeRoad 并弹确认', () => {
        expect(source).toContain('selectedFusions')
        expect(source).toContain('取消融合')
        expect(source).toContain('confirmUnmerge')
        expect(source).toContain('unmergeRoad(')
        expect(source).toContain('window.confirm')
        expect(source).toContain('fusionUnmergeReason')
      })

      it('监听 merge / unmerge / routeRequired / routeChange 并展示车辆路线指派面板', () => {
        for (const event of ['merge', 'unmerge', 'routeRequired', 'routeChange']) {
          expect(source).toContain(`.on('${event}'`)
        }
        expect(source).toContain('routePrompt')
        expect(source).toContain('applyRouteOption')
        expect(source).toContain('setVehicleRoute(')
        expect(source).toContain('getVehicleRoute(')
        expect(source).toContain('车辆路线需要重新指定')
      })
    })
  }
})

describe('Road 示例页 UI（Step 9：混合贴地）', () => {
  for (const file of PAGES) {
    describe(file, () => {
      const source = readFileSync(resolve(ROOT, file), 'utf8')

      it('贴地下拉包含「混合贴地」选项，并保留 lang="ts"', () => {
        expect(source).toContain('<script lang="ts">')
        expect(source).toContain('混合贴地（模型优先）')
        expect(source).toMatch(/value="mixed"/)
      })

      it('提供混合贴地参数（过渡距离 / 最大高差）并调用 setSurface mixed', () => {
        expect(source).toContain('混合贴地参数')
        expect(source).toContain('过渡距离')
        expect(source).toContain('最大高差')
        expect(source).toContain('mixedBlendMeters')
        expect(source).toContain('mixedMaxBlendStep')
        expect(source).toContain('applyMixedConfig')
        expect(source).toContain('blendMeters')
        expect(source).toContain('maxBlendStep')
      })

      it('提供控制点来源编辑（自动 / 贴模型 / 贴地面）与快捷按钮', () => {
        expect(source).toContain('控制点来源')
        expect(source).toContain('全部自动')
        expect(source).toContain('全部贴地面')
        expect(source).toContain('applyPointClamp')
        expect(source).toContain('setAllPointClamp')
        expect(source).toContain('setPointClamp(')
        expect(source).toContain('RoadPointClamp')
      })

      it('展示 getClampSamples 诊断统计与强制模型未命中告警', () => {
        expect(source).toContain('getClampSamples(')
        expect(source).toContain('refreshClampSamples')
        expect(source).toContain('mixedDiagText')
        expect(source).toContain('mixedWarning')
        expect(source).toContain('刷新诊断')
        expect(source).toContain('未命中模型')
        expect(source).toContain('RoadClampSampleInfo')
      })

      it('车辆列表提供常驻「切换路线」下拉，可按融合岔路口把模型指派到支路', () => {
        expect(source).toContain('切换路线')
        expect(source).toContain('bindingRouteOptions')
        expect(source).toContain('bindingRouteById')
        expect(source).toContain('bindingRoadId')
        expect(source).toContain('changeBindingRoute')
        expect(source).toContain('getJunctions()')
        expect(source).toContain('mergeRef')
      })

      it('绑定道路查找使用实时道路快照，避免新绑定后下拉因 roads 未刷新而消失', () => {
        expect(source).toContain('liveRoads')
        expect(source).toMatch(/bindingRoadId\([\s\S]{0,260}liveRoads\(\)/)
        expect(source).toMatch(/bindingRouteOptions\([\s\S]{0,900}liveRoads\(\)/)
        if (file.includes('road-terrain')) {
          expect(source).toContain('syncBindingsFromRoads')
          expect(source).toMatch(/refreshRoads\(\)\s*\{[\s\S]{0,400}syncBindingsFromRoads\(\)/)
          expect(source).toMatch(/this\.bindings\.push\([\s\S]{0,120}this\.refreshRoads\(\)/)
        }
      })

      it('绘制新道路沿用面板选择的贴地方式，不被硬编码回跟随地形', () => {
        expect(source).toContain('clamp: this.')
        expect(source).not.toMatch(/startDraw\(\)[\s\S]{0,400}clamp:\s*'terrain'/)
        if (file.includes('road-terrain')) {
          expect(source).toMatch(/onClampSelect\([\s\S]{0,350}drawClamp\s*=\s*clamp/)
        } else {
          expect(source).toContain('applyClamp')
        }
      })

      it('贴地与混合贴地的外部地表拾取器收到当前贴地方式，可优先拾取模型表面', () => {
        expect(source).toMatch(/setSurfacePicker\([\s\S]{0,250}pickSurfaceAt\(position,\s*clamp\)/)
        expect(source).toContain('pickModelSurfaceAt')
        expect(source).toMatch(/pickSurfaceAt\([\s\S]{0,500}pickModelSurfaceAt\(position\)/)
      })
    })
  }
})