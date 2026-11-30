import { createApp } from 'vue'
// Cesium 自己的控件样式。少了它，canvas 不会被撑满容器，地球会缩在左上角一小块
import 'cesium/Build/Cesium/Widgets/widgets.css'
import App from './App.vue'
import './style.css'

createApp(App).mount('#app')
