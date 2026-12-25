// Tree-shaken ECharts registration. Importing this module once (it runs for its
// side effects) registers only the renderer, chart types, and components the
// metrics panels actually use, keeping the SPA bundle lean. Any component that
// renders a chart should `import '@/lib/echarts'` alongside the vue-echarts
// `VChart` component.

import { BarChart, LineChart } from 'echarts/charts';
import {
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  TooltipComponent,
} from 'echarts/components';
import { use } from 'echarts/core';
import { CanvasRenderer } from 'echarts/renderers';

use([
  CanvasRenderer,
  LineChart,
  BarChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  DataZoomComponent,
]);

/** ECharts draws on a canvas, so it gets the values of the tokens of app.scss. */
export function chartTheme(dark: boolean) {
  const text = dark ? '#a1a1a1' : '#666666';
  const line = dark ? '#242424' : '#eaeaea';
  const axis = {
    axisLine: { show: false },
    axisTick: { show: false },
    axisLabel: { color: text, fontSize: 12 },
    splitLine: { lineStyle: { color: line } },
  };
  return {
    color: dark
      ? ['#47a8ff', '#c472fb', '#00ca50', '#ff9300', '#ff4d8d', '#00cfb7']
      : ['#006bff', '#8e4ec6', '#28a948', '#ff990a', '#ea3e83', '#12a594'],
    textStyle: { fontFamily: "'Geist Variable', sans-serif" },
    line: { lineStyle: { width: 1.5 } },
    legend: { textStyle: { color: text }, icon: 'circle', itemWidth: 8, itemHeight: 8, itemGap: 16 },
    tooltip: {
      backgroundColor: dark ? '#0a0a0a' : '#ffffff',
      borderColor: dark ? '#3d3d3d' : '#eaeaea',
      borderRadius: 8,
      textStyle: { color: dark ? '#ededed' : '#171717', fontSize: 13 },
      axisPointer: { lineStyle: { color: dark ? '#3d3d3d' : '#d4d4d4' } },
    },
    timeAxis: { ...axis, splitLine: { show: false } },
    valueAxis: axis,
  };
}
