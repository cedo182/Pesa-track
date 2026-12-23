const EMERALD = "#10b981";
const ROSE = "#fb7185";
const SLATE = "#94a3b8";
const NAVY = "#0d192b";
const CARD = "#111c2e";
const BORDER = "#1e293b";

// Truncate text so it fits within maxWidth, appending an ellipsis.
function truncateText(ctx, text, maxWidth) {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let cut = text;
  while (cut.length > 0 && ctx.measureText(cut + "\u2026").width > maxWidth) {
    cut = cut.slice(0, -1);
  }
  return cut + "\u2026";
}

// Size the donut canvas so the chart and its legend fit without clipping.
// The legend is drawn inside the canvas below the donut, so the canvas must be
// tall enough for: chart area + legend rows. This runs before getCtx() so the
// internal buffer matches the enlarged CSS height.
function sizeDonutCanvas(canvas, items) {
  const rect = canvas.getBoundingClientRect();
  const width = rect.width || 300;
  let height = rect.height || 300;

  if (!items || items.length === 0) return;

  const isNarrow = width < 300;
  const colCount = isNarrow ? 1 : 2;
  const rowsNeeded = Math.ceil(items.length / colCount);
  // legendStartY = centerY + radius + 20; with height >= width this is
  // height/2 + width/2 - 30. Require legendStartY + rows*rowHeight <= height,
  // i.e. height >= width - 60 + rows*40, plus a small bottom margin.
  const neededHeight = Math.max(height, width, width - 60 + rowsNeeded * 40 + 30);

  if (neededHeight > height) {
    canvas.style.height = neededHeight + "px";
  }
}

function getCtx(canvasId) {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return null;
  const ctx = canvas.getContext("2d");
  // Handle HiDPI displays
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  canvas.width = rect.width * dpr;
  canvas.height = rect.height * dpr;
  ctx.scale(dpr, dpr);
  return { canvas, ctx };
}

function drawBarChart(canvasId, labels, incomeData, expenseData) {
  const { canvas, ctx } = getCtx(canvasId);
  if (!ctx) return;

  const padding = { top: 30, right: 30, bottom: 40, left: 50 };
  const width = canvas.width - padding.left - padding.right;
  const height = canvas.height - padding.top - padding.bottom;

  ctx.clearRect(0, 0, canvas.width, canvas.height);

  if (labels.length === 0) {
    ctx.fillStyle = SLATE;
    ctx.font = "14px Arial";
    ctx.textAlign = "center";
    ctx.fillText("No data available", canvas.width / 2, canvas.height / 2);
    return;
  }

  const max = Math.max(
    ...incomeData,
    ...expenseData,
    1
  );
  const barWidth = width / (labels.length * 2.5);
  const groupGap = width / labels.length * 0.25;

  // Y axis labels
  const ticks = 5;
  for (let i = 0; i <= ticks; i++) {
    const val = (max / ticks) * i;
    const y = padding.top + height - (height / max) * val;
    ctx.fillStyle = SLATE;
    ctx.font = "11px Arial";
    ctx.textAlign = "right";
    ctx.fillText("KSh " + Math.round(val).toLocaleString(), padding.left - 8, y + 4);
    ctx.beginPath();
    ctx.strokeStyle = BORDER;
    ctx.lineWidth = 1;
    ctx.moveTo(padding.left, y);
    ctx.lineTo(padding.left + width, y);
    ctx.stroke();
  }

  // Bars
  labels.forEach((label, i) => {
    const x = padding.left + i * (width / labels.length) + groupGap;
    const incHeight = (height / max) * incomeData[i];
    const expHeight = (height / max) * expenseData[i];

    // Income bar (emerald)
    ctx.fillStyle = EMERALD;
    ctx.fillRect(x, padding.top + height - incHeight, barWidth, incHeight);

    // Expense bar (rose)
    ctx.fillStyle = ROSE;
    ctx.fillRect(x + barWidth + 4, padding.top + height - expHeight, barWidth, expHeight);
  });

  // X axis labels
  ctx.fillStyle = SLATE;
  ctx.font = "11px Arial";
  ctx.textAlign = "center";
  labels.forEach((label, i) => {
    const x =
      padding.left +
      i * (width / labels.length) +
      barWidth +
      barWidth / 2 +
      2;
    const displayLabel = label.length > 6 ? label.slice(5, 7) + "/" + label.slice(0, 4) : label;
    ctx.fillText(displayLabel, x, padding.top + height + 20);
  });

  // Legend
  const legendY = padding.top + height + 40;
  ctx.fillStyle = EMERALD;
  ctx.fillRect(padding.left, legendY, 10, 10);
  ctx.fillStyle = "#f8fafc";
  ctx.font = "12px Arial";
  ctx.fillText("Income", padding.left + 16, legendY + 8);
  ctx.fillStyle = ROSE;
  ctx.fillRect(padding.left + 90, legendY, 10, 10);
  ctx.fillStyle = "#f8fafc";
  ctx.fillText("Expenses", padding.left + 106, legendY + 8);
}

function drawLineChart(canvasId, labels, incomeData, expenseData) {
  const { canvas, ctx } = getCtx(canvasId);
  if (!ctx) return;

  const padding = { top: 30, right: 30, bottom: 50, left: 50 };
  const width = canvas.width - padding.left - padding.right;
  const height = canvas.height - padding.top - padding.bottom;

  ctx.clearRect(0, 0, canvas.width, canvas.height);

  if (labels.length === 0) {
    ctx.fillStyle = SLATE;
    ctx.font = "14px Arial";
    ctx.textAlign = "center";
    ctx.fillText("No data available", canvas.width / 2, canvas.height / 2);
    return;
  }

  const allValues = [...incomeData, ...expenseData];
  const max = Math.max(...allValues, 1);

  // Draw grid + axes
  const ticks = 5;
  for (let i = 0; i <= ticks; i++) {
    const val = (max / ticks) * i;
    const y = padding.top + height - (height / max) * val;
    ctx.beginPath();
    ctx.strokeStyle = BORDER;
    ctx.lineWidth = 1;
    ctx.moveTo(padding.left, y);
    ctx.lineTo(padding.left + width, y);
    ctx.stroke();

    ctx.fillStyle = SLATE;
    ctx.font = "11px Arial";
    ctx.textAlign = "right";
    ctx.fillText(Math.round(val).toLocaleString(), padding.left - 8, y + 4);
  }

  function linePoints(values) {
    return values.map((v, i) => {
      const x = padding.left + (i / (labels.length - 1 || 1)) * width;
      const y = padding.top + height - (height / max) * v;
      return { x, y };
    });
  }

  const incPoints = linePoints(incomeData);
  const expPoints = linePoints(expenseData);

  // Draw area under expense
  ctx.beginPath();
  ctx.moveTo(padding.left, padding.top + height);
  expPoints.forEach((p) => ctx.lineTo(p.x, p.y));
  ctx.lineTo(padding.left + width, padding.top + height);
  ctx.closePath();
  ctx.fillStyle = "rgba(251, 113, 133, 0.15)";
  ctx.fill();

  // Draw lines
  function drawLine(points, color) {
    ctx.beginPath();
    points.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.stroke();

    points.forEach((p) => {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 3, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    });
  }

  drawLine(incPoints, EMERALD);
  drawLine(expPoints, ROSE);

  // X labels
  ctx.fillStyle = SLATE;
  ctx.font = "11px Arial";
  ctx.textAlign = "center";
  labels.forEach((label, i) => {
    const x = padding.left + (i / (labels.length - 1 || 1)) * width;
    const displayLabel = label.length > 6 ? label.slice(5, 7) + "/" + label.slice(0, 4) : label;
    ctx.fillText(displayLabel, x, padding.top + height + 20);
  });

  // Legend
  const legendY = padding.top + height + 50;
  ctx.fillStyle = EMERALD;
  ctx.fillRect(padding.left, legendY, 10, 10);
  ctx.fillStyle = "#f8fafc";
  ctx.font = "12px Arial";
  ctx.fillText("Income", padding.left + 16, legendY + 8);
  ctx.fillStyle = ROSE;
  ctx.fillRect(padding.left + 90, legendY, 10, 10);
  ctx.fillStyle = "#f8fafc";
  ctx.fillText("Expenses", padding.left + 106, legendY + 8);
}

function drawDonutChart(canvasId, items, total) {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return;

  // Ensure the canvas is tall enough to contain the donut and its legend
  // before measuring it, so nothing is clipped.
  sizeDonutCanvas(canvas, items);

  const { canvas: sizedCanvas, ctx } = getCtx(canvasId);
  if (!ctx) return;

  const centerX = sizedCanvas.width / 2;
  const centerY = sizedCanvas.height / 2 - 10;
  const radius = Math.min(sizedCanvas.width, sizedCanvas.height) / 2 - 40;
  const innerRadius = radius * 0.55;

  ctx.clearRect(0, 0, sizedCanvas.width, sizedCanvas.height);

  if (!items || items.length === 0 || total <= 0) {
    ctx.fillStyle = SLATE;
    ctx.font = "14px Arial";
    ctx.textAlign = "center";
    ctx.fillText("No spending data", centerX, centerY);
    return;
  }

  const colors = [EMERALD, ROSE, "#60a5fa", "#f59e0b", "#a78bfa", "#34d399", "#fb7185"];
  let currentAngle = -Math.PI / 2;

  items.forEach((item, i) => {
    const sliceAngle = (item.amount / total) * 2 * Math.PI;
    ctx.beginPath();
    ctx.moveTo(centerX, centerY);
    ctx.arc(centerX, centerY, radius, currentAngle, currentAngle + sliceAngle);
    ctx.closePath();
    ctx.fillStyle = colors[i % colors.length];
    ctx.fill();
    currentAngle += sliceAngle;
  });

  // Inner circle (donut hole)
  ctx.beginPath();
  ctx.arc(centerX, centerY, innerRadius, 0, 2 * Math.PI);
  ctx.fillStyle = NAVY;
  ctx.fill();

  // Center text
  ctx.fillStyle = "#f8fafc";
  ctx.textAlign = "center";
  ctx.font = "bold 18px Arial";
  ctx.fillText("KSh " + total.toLocaleString("en-KE"), centerX, centerY - 6);
  ctx.font = "12px Arial";
  ctx.fillStyle = SLATE;
  ctx.fillText("Total Spent", centerX, centerY + 14);

  // Legend
  const legendStartY = centerY + radius + 20;
  const isNarrow = sizedCanvas.width < 300;
  // Stack legend items in a single column on narrow canvases so long category
  // names wrap downward instead of overflowing horizontally.
  const colCount = isNarrow ? 1 : 2;
  const colWidth = isNarrow ? sizedCanvas.width - 40 : sizedCanvas.width / 2;
  const rowHeight = isNarrow ? 20 : 20;
  ctx.font = "12px Arial";
  ctx.textAlign = "left";
  items.forEach((item, i) => {
    const col = i % colCount;
    const row = Math.floor(i / colCount);
    const x = col * colWidth + 20;
    const y = legendStartY + row * rowHeight;
    ctx.fillStyle = colors[i % colors.length];
    ctx.fillRect(x, y - 6, 10, 10);
    ctx.fillStyle = "#f8fafc";
    // Leave room for the color swatch + padding; truncate long names.
    const maxTextWidth = colWidth - 28;
    const label = truncateText(ctx, item.category, maxTextWidth);
    ctx.fillText(label, x + 16, y - 1);
    ctx.fillStyle = SLATE;
    ctx.font = "11px Arial";
    ctx.fillText(item.percentage + "%", x + 16, y + 12);
    ctx.font = "12px Arial";
  });
}

export { drawBarChart, drawLineChart, drawDonutChart };
