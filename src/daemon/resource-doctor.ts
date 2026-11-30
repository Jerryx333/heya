import { resourceAlerts, type ResourceMetrics } from './resources.ts';

export function resourceDoctor(metrics: ResourceMetrics) {
  const alerts = resourceAlerts(metrics);
  const percent = (value: number | undefined) => value === undefined ? '未知' : `${value.toFixed(1)}%`;
  const files = (usage: ResourceMetrics['processFiles']) =>
    usage ? `${usage.used}/${usage.limit ?? '未知'}（${percent(usage.percent)}）` : '未知';
  const disk = (usage: ResourceMetrics['homeDisk']) =>
    usage ? `${(usage.freeBytes / 1024 ** 3).toFixed(1)} GiB（${percent(usage.freePercent)}）` : '未知';
  const { tcp, memoryPressureLevel: memory } = metrics;
  const lines = [
    '本机资源',
    tcp ? `  TCP ${tcp.connections} 条，临时端口占用 ${percent(tcp.percent)}，TIME_WAIT ${tcp.timeWait} 条（无所属进程）` : '  TCP 未知',
    `  文件句柄 进程 ${files(metrics.processFiles)}，系统 ${files(metrics.systemFiles)}`,
    `  磁盘剩余 HEYA_HOME ${disk(metrics.homeDisk)}，根卷 ${disk(metrics.rootDisk)}`,
    `  内存压力 ${memory === 1 ? '正常' : memory === 2 ? '警告' : memory === 4 ? '严重' : '未知'}，可用内存指标 ${percent(metrics.memoryFreePercent)}`,
    ...alerts.map(alert => `  ${alert.title}`),
  ];
  if (metrics.unavailable.length) lines.push(`  采集失败 ${metrics.unavailable.join('、')}`);
  return { text: lines.join('\n'), failed: alerts.some(alert => alert.critical) };
}
