const css = getComputedStyle(document.documentElement);
const COLOR = {
  series1: css.getPropertyValue('--series-1').trim(),
  grid: css.getPropertyValue('--grid').trim(),
  muted: css.getPropertyValue('--text-muted').trim(),
  secondary: css.getPropertyValue('--text-secondary').trim(),
};
Chart.defaults.font.family = 'system-ui, -apple-system, "Segoe UI", sans-serif';
Chart.defaults.font.size = 12;
Chart.defaults.color = COLOR.secondary;

let funnelChart;

function renderFunnel(data) {
  const labels = data.stages.map((s) => s.label);
  const counts = data.stages.map((s) => s.count);
  if (funnelChart) {
    funnelChart.data.labels = labels;
    funnelChart.data.datasets[0].data = counts;
    funnelChart.update();
  } else {
    funnelChart = new Chart(document.getElementById('funnelChart'), {
      type: 'bar',
      data: {
        labels,
        datasets: [
          {
            data: counts,
            backgroundColor: COLOR.series1,
            borderRadius: { topLeft: 0, bottomLeft: 0, topRight: 4, bottomRight: 4 },
            borderSkipped: false,
            barThickness: 18,
            categoryPercentage: 0.7,
          },
        ],
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: { callbacks: { label: (ctx) => ` ${fmtInt(ctx.parsed.x)} users` } },
        },
        scales: {
          x: { beginAtZero: true, grid: { color: COLOR.grid }, ticks: { color: COLOR.muted } },
          y: { grid: { display: false }, ticks: { color: COLOR.secondary } },
        },
      },
    });
  }
  document.getElementById('funnelBody').innerHTML = data.stages
    .map((s) => `<tr><td class="strong">${escapeHtml(s.label)}</td><td>${fmtInt(s.count)}</td><td>${s.pct}%</td></tr>`)
    .join('');

  const watched = data.stages.find((s) => s.label === 'Watched any video');
  document.getElementById('kpiWatchedAfter').textContent = watched ? `${watched.pct}%` : '—';
  document.getElementById('kpiWatchedAfterSub').textContent = watched ? `${fmtInt(watched.count)} of ${fmtInt(data.paid)} paid users` : ' ';
}

function userCellHtml(u) {
  if (!u.userId) return `<span title="No original user_id captured for this user">${escapeHtml(u.pseudoId.slice(0, 8))}… (no ID)</span>`;
  const qs = new URLSearchParams({ user: u.userId });
  if (u.lastActiveDate) qs.set('date', u.lastActiveDate);
  return `<a class="user-link" href="/live.html?${qs.toString()}">${escapeHtml(u.userId)}</a>`;
}

function powerUserRowHtml(u, i) {
  return `<tr>
    <td><span class="rank-badge">${i + 1}</span></td>
    <td>${userCellHtml(u)}</td>
    <td>${escapeHtml(u.platform || '—')}</td>
    <td class="strong">${fmtDuration(u.activeMs)}</td>
    <td>${fmtInt(u.sessionCount)}</td>
    <td>${fmtInt(u.eventCount)}</td>
    <td>${new Date(u.lastActiveTs).toLocaleString()}</td>
  </tr>`;
}

async function loadPowerUsers(segment, bodyId, emptyId) {
  const rows = await fetchJSON(`/api/insights/power-users?segment=${segment}&limit=100&days=30`);
  document.getElementById(bodyId).innerHTML = rows.map((u, i) => powerUserRowHtml(u, i)).join('');
  document.getElementById(emptyId).style.display = rows.length ? 'none' : 'block';
}

async function loadAll() {
  try {
    const [summary, funnel] = await Promise.all([fetchJSON('/api/insights/summary?days=30'), fetchJSON('/api/insights/funnel?days=30')]);
    document.getElementById('kpiPaidUsers').textContent = fmtInt(summary.paidUsers);
    document.getElementById('kpiFreeUsers').textContent = fmtInt(summary.freeUsers);
    document.getElementById('kpiAvgPaid').textContent = fmtDuration(summary.avgTimeSpentPaidMs);
    renderFunnel(funnel);
    await Promise.all([loadPowerUsers('paid', 'paidBody', 'paidEmpty'), loadPowerUsers('free', 'freeBody', 'freeEmpty')]);
    setStatusPill(document.getElementById('statusDot'), document.getElementById('statusText'), true, `updated ${fmtClock(Date.now())}`);
  } catch (e) {
    console.error(e);
    setStatusPill(document.getElementById('statusDot'), document.getElementById('statusText'), false, 'connection issue — retrying');
  }
}

loadAll();
setInterval(loadAll, 60000);
