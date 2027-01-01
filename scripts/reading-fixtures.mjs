// Deterministic M0 reading samples. Never write to a user's notes directory.
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = await mkdtemp(join(tmpdir(), 'pi-md-reading-'));
console.log(root);

async function sample(name, bytes, title, body) {
  const header = `# ${title}\n\n[跳至末尾](#end)\n\n`;
  const footer = '\n<a id="end"></a>\n\n## End\n\n末尾检索标记：TIM1_CCR4\n';
  const blocks = [header];
  let remaining = bytes - Buffer.byteLength(header + footer);
  for (let i = 1; ; i++) {
    const section = `## ${title} ${i}\n\n${typeof body === 'function' ? body(i) : body}\n\n`;
    const length = Buffer.byteLength(section);
    if (length > remaining) break;
    blocks.push(section);
    remaining -= length;
  }
  blocks.push(' '.repeat(remaining), footer);
  await writeFile(join(root, name), blocks.join(''), { flag: 'wx' });
  console.log(`${name}: ${bytes} bytes, ${blocks.length - 3} sections`);
}

await sample('01-note.md', 100 * 1024, '电流采样记录', `在 PWM 周期内调整 ADC 采样时刻，比较不同负载下的电流波形。记录触发源、采样时间与放大器建立时间。\n\n- 板卡：STM32G474\n- 记录通道：A 相电流、B 相电流\n- 对照组：保持母线电压不变`);
await sample('02-report.md', 1024 ** 2, '电机控制实验报告', `### 观察\n\n${'在低速运行时，分别记录实际转速、给定转速以及电流环输出。切换负载后检查稳态偏差和瞬态响应，比较两组记录的采样周期。'.repeat(12)}\n\n> **复核要点**：保留原始记录与测试条件，区分观察结果和推测。`);
await sample('03-mixed.md', 3 * 1024 ** 2, '寄存器和测量值', '```c\n' +
  'if (ready) {\n    samples[index++] = read_adc();\n}\n'.repeat(12) + '```\n\n' +
  '| 通道 | 寄存器 | 计数值 |\n| --- | --- | ---: |\n' +
  Array.from({ length: 16 }, (_, i) => `| CH${i} | ADC_DR | ${1024 + i} |`).join('\n'));

// A lab notebook rather than a multi-MiB report: short comments, firmware
// excerpts and dense tables of readings across a sweep of trigger offsets.
await sample('04-mixed-100k.md', 100 * 1024, '采样窗口扫描', step => {
  const offset = 100 + step * 5;
  const rows = Array.from({ length: 16 }, (_, i) => {
    const a = 2048 + (step * 13 + i * 7) % 31 - 15;
    const b = 2048 + (step * 17 + i * 11) % 37 - 18;
    return `| ${i + 1} | ${a} | ${b} | ${a - b} |`;
  });
  return `母线 **24 V**，PWM 频率 20 kHz。触发偏移调整到 ${offset} 个时钟周期，丢弃第一组读数。\n\n` +
    '```c\n' + `TIM1->CCR4 = ${offset};\n` +
    'wait_for_trigger();\nfor (size_t i = 0; i < 16; ++i) {\n    wait_for_trigger();\n    samples[i] = ADC12_COMMON->CDR;\n}\n```\n\n' +
    '| 序号 | ADC1 | ADC2 | 差值 |\n| ---: | ---: | ---: | ---: |\n' + rows.join('\n');
});
