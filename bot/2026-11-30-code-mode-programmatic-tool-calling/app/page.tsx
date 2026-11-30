import summary from '../results/summary.json';

export default function Home() {
  const rows = [
    ['H1 延迟结果续跑', summary.H1.conclusion],
    ['H2 中断停止循环', summary.H2.conclusion],
    ['H3 等待工具审批', summary.H3.conclusion],
    ['H4 allowedCallers 传入模型', summary.H4.conclusion],
    ['H4 prepareTools 映射', summary.H4.mapping.conclusion],
    ['H5 容器 ID 转发', summary.H5.conclusion],
    ['H6 过滤后缩小历史体积', summary.H6.conclusion],
  ];

  return (
    <main>
      <h1>Programmatic Tool Calling 离线实验</h1>
      <table>
        <thead><tr><th scope="col">假设</th><th scope="col">结论</th></tr></thead>
        <tbody>
          {rows.map(([label, conclusion]) => (
            <tr key={label}><th scope="row">{label}</th><td>{conclusion}</td></tr>
          ))}
        </tbody>
      </table>
    </main>
  );
}
