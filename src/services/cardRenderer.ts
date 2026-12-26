import type { CardData, QRCheckState } from '../types';
import {
  createQRMatrix,
  encodeForQR,
  formatDuration,
  formatSlotSchedule,
} from './cardCodec';

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function measureTagsRows(
  ctx: CanvasRenderingContext2D,
  tags: string[],
  maxWidth: number,
  font: string,
  padX: number,
  gapX: number,
  chipH: number,
  gapY: number,
): { rows: Array<Array<{ text: string; w: number }>>; totalHeight: number } {
  if (!tags || tags.length === 0) return { rows: [], totalHeight: 0 };
  ctx.font = font;
  const rows: Array<Array<{ text: string; w: number }>> = [];
  let curRow: Array<{ text: string; w: number }> = [];
  let curX = 0;

  for (const tag of tags) {
    const chipW = ctx.measureText(tag).width + padX * 2;
    if (curRow.length > 0 && curX + chipW > maxWidth) {
      rows.push(curRow);
      curRow = [{ text: tag, w: chipW }];
      curX = chipW + gapX;
    } else {
      curRow.push({ text: tag, w: chipW });
      curX += chipW + gapX;
    }
  }
  if (curRow.length > 0) rows.push(curRow);
  return { rows, totalHeight: rows.length * chipH + (rows.length - 1) * gapY };
}

function truncateText(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
  if (ctx.measureText(text).width <= maxW) return text;
  let s = text;
  while (s.length > 1 && ctx.measureText(s + '…').width > maxW) s = s.slice(0, -1);
  return s + '…';
}

export function renderCaregiverCard(
  canvas: HTMLCanvasElement,
  data: CardData,
): QRCheckState {
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return { ok: false, level: 'error', payloadLen: 0, ec: null };
  }

  const qrPayload = encodeForQR(data);
  const qrRes = createQRMatrix(qrPayload);

  const W = 1200;
  const OUTER_PAD = 36;
  const INNER_W = W - OUTER_PAD * 2;
  const FONT_FAMILY = '"Noto Sans TC", "PingFang TC", "Microsoft JhengHei", "Google Sans", sans-serif';
  const headerH = 195;

  const tagLayout = measureTagsRows(
    ctx,
    data.tags,
    INNER_W - 64,
    `700 26px ${FONT_FAMILY}`,
    22,
    12,
    46,
    12,
  );
  const tagsSectionH = data.tags.length > 0 ? tagLayout.totalHeight + 48 : 28;

  const slotHeights = data.slots.map((slot) => {
    const areaLayout = measureTagsRows(
      ctx,
      slot.areas,
      INNER_W - 240,
      `700 22px ${FONT_FAMILY}`,
      14,
      8,
      36,
      8,
    );
    return 198 + (slot.areas.length > 0 ? Math.max(40, areaLayout.totalHeight) + 28 : 0);
  });

  const slotsHeaderH = 58;
  const slotsGap = 20;
  const slotsTotalH =
    data.slots.length > 0
      ? slotsHeaderH + slotHeights.reduce((a, b) => a + b, 0) + (data.slots.length - 1) * slotsGap + 24
      : slotsHeaderH + 90;

  const footerH = 330;
  const totalH = OUTER_PAD + headerH + tagsSectionH + slotsTotalH + footerH + OUTER_PAD;
  canvas.width = W;
  canvas.height = totalH;

  ctx.fillStyle = '#E2E8F0';
  ctx.fillRect(0, 0, W, totalH);

  ctx.save();
  ctx.shadowColor = 'rgba(15, 23, 42, 0.10)';
  ctx.shadowBlur = 24;
  ctx.shadowOffsetY = 8;
  roundRectPath(ctx, OUTER_PAD, OUTER_PAD, INNER_W, totalH - OUTER_PAD * 2, 28);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.restore();

  ctx.save();
  roundRectPath(ctx, OUTER_PAD, OUTER_PAD, INNER_W, totalH - OUTER_PAD * 2, 28);
  ctx.clip();

  let curY = OUTER_PAD;

  // Header Banner
  const grad = ctx.createLinearGradient(OUTER_PAD, curY, OUTER_PAD + INNER_W, curY + headerH);
  grad.addColorStop(0, '#0F766E');
  grad.addColorStop(1, '#115E59');
  ctx.fillStyle = grad;
  ctx.fillRect(OUTER_PAD, curY, INNER_W, headerH);

  ctx.fillStyle = 'rgba(255, 255, 255, 0.06)';
  ctx.beginPath();
  ctx.arc(OUTER_PAD + INNER_W - 80, curY + 30, 140, 0, Math.PI * 2);
  ctx.fill();

  roundRectPath(ctx, OUTER_PAD + 40, curY + 30, 210, 38, 19);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.18)';
  ctx.fill();
  ctx.fillStyle = '#CCFBF1';
  ctx.font = `700 21px ${FONT_FAMILY}`;
  ctx.textBaseline = 'middle';
  ctx.fillText('居服員空檔名片', OUTER_PAD + 68, curY + 50);

  ctx.fillStyle = '#FFFFFF';
  ctx.font = `900 62px ${FONT_FAMILY}`;
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(data.name || '（尚未填寫姓名）', OUTER_PAD + 40, curY + 148);

  ctx.textAlign = 'right';
  if (data.org) {
    ctx.fillStyle = '#E2E8F0';
    ctx.font = `700 26px ${FONT_FAMILY}`;
    ctx.fillText(data.org, OUTER_PAD + INNER_W - 40, curY + 95);
  }
  if (data.phone) {
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 30px ${FONT_FAMILY}`;
    ctx.fillText(`📞 ${data.phone}`, OUTER_PAD + INNER_W - 40, curY + 142);
  }
  ctx.textAlign = 'left';
  curY += headerH;

  // Tags
  if (data.tags.length > 0) {
    ctx.fillStyle = '#F8FAFC';
    ctx.fillRect(OUTER_PAD, curY, INNER_W, tagsSectionH);
    ctx.fillStyle = '#E2E8F0';
    ctx.fillRect(OUTER_PAD, curY + tagsSectionH - 1, INNER_W, 1);
    let ty = curY + 24;
    ctx.font = `700 26px ${FONT_FAMILY}`;
    ctx.textBaseline = 'middle';
    for (const row of tagLayout.rows) {
      let tx = OUTER_PAD + 36;
      for (const item of row) {
        let bg = '#CCFBF1';
        let fg = '#0F766E';
        let bd = '#99F6E4';
        if (item.text === '男生') {
          bg = '#DBEAFE';
          fg = '#1D4ED8';
          bd = '#93C5FD';
        } else if (item.text === '女生') {
          bg = '#FCE7F3';
          fg = '#BE185D';
          bd = '#F9A8D4';
        }
        roundRectPath(ctx, tx, ty, item.w, 46, 23);
        ctx.fillStyle = bg;
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = bd;
        ctx.stroke();
        ctx.fillStyle = fg;
        ctx.fillText(item.text, tx + 22, ty + 24);
        tx += item.w + 12;
      }
      ty += 58;
    }
  }
  curY += tagsSectionH;

  // Slots
  ctx.fillStyle = '#0F172A';
  ctx.font = `900 28px ${FONT_FAMILY}`;
  ctx.textBaseline = 'middle';
  ctx.fillText(`可銜接空檔時段（共 ${data.slots.length} 筆）`, OUTER_PAD + 36, curY + 34);
  curY += slotsHeaderH;

  if (data.slots.length === 0) {
    roundRectPath(ctx, OUTER_PAD + 36, curY, INNER_W - 72, 74, 16);
    ctx.fillStyle = '#F8FAFC';
    ctx.fill();
    ctx.strokeStyle = '#CBD5E1';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#64748B';
    ctx.font = `500 24px ${FONT_FAMILY}`;
    ctx.textAlign = 'center';
    ctx.fillText('尚未填寫空檔時段', OUTER_PAD + INNER_W / 2, curY + 38);
    ctx.textAlign = 'left';
  } else {
    data.slots.forEach((slot, idx) => {
      const cardX = OUTER_PAD + 36;
      const cardW = INNER_W - 72;
      const cardH = slotHeights[idx];
      const isDates = slot.scheduleType === 'dates';

      roundRectPath(ctx, cardX, curY, cardW, cardH, 18);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#CBD5E1';
      ctx.stroke();

      ctx.save();
      roundRectPath(ctx, cardX, curY, cardW, cardH, 18);
      ctx.clip();
      ctx.fillStyle = isDates ? '#4338CA' : '#0D9488';
      ctx.fillRect(cardX, curY, 12, cardH);
      ctx.restore();

      const durText = slot.noNext
        ? '後續無排案（可彈性銜接）'
        : formatDuration(slot.endTime, slot.nextTime);
      let durPillW = 0;
      if (durText) {
        ctx.font = `700 21px ${FONT_FAMILY}`;
        durPillW = ctx.measureText(durText).width + 30;
        const pillX = cardX + cardW - 24 - durPillW;
        roundRectPath(ctx, pillX, curY + 21, durPillW, 36, 18);
        ctx.fillStyle = slot.noNext ? '#DCFCE7' : '#FEF3C7';
        ctx.fill();
        ctx.fillStyle = slot.noNext ? '#166534' : '#92400E';
        ctx.fillText(durText, pillX + 15, curY + 40);
      }

      const schedLabel = isDates
        ? `📅 ${formatSlotSchedule(slot, false)}`
        : formatSlotSchedule(slot, false);
      ctx.font = `900 23px ${FONT_FAMILY}`;
      const maxBadgeW = cardW - 56 - (durPillW > 0 ? durPillW + 20 : 0);
      const displaySched = truncateText(ctx, schedLabel, maxBadgeW - 36);
      const badgeW = Math.min(maxBadgeW, Math.max(122, ctx.measureText(displaySched).width + 36));

      roundRectPath(ctx, cardX + 28, curY + 18, badgeW, 42, 10);
      ctx.fillStyle = isDates ? '#4338CA' : '#0F766E';
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.textBaseline = 'middle';
      ctx.fillText(displaySched, cardX + 46, curY + 40);

      const boxY = curY + 74;
      const boxH = 106;
      const halfW = (cardW - 112) / 2;
      const leftX = cardX + 28;
      const rightX = leftX + halfW + 56;

      roundRectPath(ctx, leftX, boxY, halfW, boxH, 14);
      ctx.fillStyle = '#F8FAFC';
      ctx.fill();
      ctx.strokeStyle = '#E2E8F0';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.fillStyle = '#64748B';
      ctx.font = `700 19px ${FONT_FAMILY}`;
      ctx.fillText('前案結束', leftX + 18, boxY + 32);
      ctx.fillStyle = '#0F172A';
      ctx.font = `900 34px ${FONT_FAMILY}`;
      ctx.fillText(slot.endTime || '未填時間', leftX + 114, boxY + 32);

      const endLoc = `${slot.endDist || ''}${slot.endRoad || ''}` || '未填寫地點';
      ctx.fillStyle = slot.endDist || slot.endRoad ? '#334155' : '#94A3B8';
      ctx.font = `700 24px ${FONT_FAMILY}`;
      ctx.fillText(truncateText(ctx, `📍 ${endLoc}`, halfW - 32), leftX + 18, boxY + 80);

      ctx.fillStyle = isDates ? '#4338CA' : '#0D9488';
      ctx.font = `900 36px ${FONT_FAMILY}`;
      ctx.textAlign = 'center';
      ctx.fillText('➔', leftX + halfW + 28, boxY + 55);
      ctx.textAlign = 'left';

      roundRectPath(ctx, rightX, boxY, halfW, boxH, 14);
      ctx.fillStyle = slot.noNext ? '#F0FDF4' : '#F8FAFC';
      ctx.fill();
      ctx.strokeStyle = slot.noNext ? '#BBF7D0' : '#E2E8F0';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      if (slot.noNext) {
        ctx.fillStyle = '#15803D';
        ctx.font = `900 30px ${FONT_FAMILY}`;
        ctx.textAlign = 'center';
        ctx.fillText('無後續行程', rightX + halfW / 2, boxY + 40);
        ctx.fillStyle = '#166534';
        ctx.font = `500 20px ${FONT_FAMILY}`;
        ctx.fillText('當天後續尚無接案', rightX + halfW / 2, boxY + 78);
        ctx.textAlign = 'left';
      } else {
        ctx.fillStyle = '#64748B';
        ctx.font = `700 19px ${FONT_FAMILY}`;
        ctx.fillText('後案開始', rightX + 18, boxY + 32);
        ctx.fillStyle = '#1E1B4B';
        ctx.font = `900 34px ${FONT_FAMILY}`;
        ctx.fillText(slot.nextTime || '未填時間', rightX + 114, boxY + 32);

        const nextLoc = `${slot.nextDist || ''}${slot.nextRoad || ''}` || '未填寫地點';
        ctx.fillStyle = slot.nextDist || slot.nextRoad ? '#334155' : '#94A3B8';
        ctx.font = `700 24px ${FONT_FAMILY}`;
        ctx.fillText(truncateText(ctx, `📍 ${nextLoc}`, halfW - 32), rightX + 18, boxY + 80);
      }

      if (slot.areas.length > 0) {
        const areaY = boxY + boxH + 18;
        ctx.fillStyle = '#B45309';
        ctx.font = `900 22px ${FONT_FAMILY}`;
        ctx.fillText('可接案區域：', cardX + 28, areaY + 18);
        const areaLayout = measureTagsRows(
          ctx,
          slot.areas,
          cardW - 180,
          `700 22px ${FONT_FAMILY}`,
          14,
          8,
          36,
          8,
        );
        let ay = areaY;
        ctx.font = `700 22px ${FONT_FAMILY}`;
        for (const row of areaLayout.rows) {
          let ax = cardX + 164;
          for (const item of row) {
            roundRectPath(ctx, ax, ay, item.w, 36, 8);
            ctx.fillStyle = '#FEF3C7';
            ctx.fill();
            ctx.strokeStyle = '#FCD34D';
            ctx.lineWidth = 1.5;
            ctx.stroke();
            ctx.fillStyle = '#92400E';
            ctx.fillText(item.text, ax + 14, ay + 19);
            ax += item.w + 8;
          }
          ay += 44;
        }
      }
      curY += cardH + slotsGap;
    });
  }

  // Footer & QR code
  const footerY = totalH - OUTER_PAD - footerH;
  ctx.fillStyle = '#F8FAFC';
  ctx.fillRect(OUTER_PAD, footerY, INNER_W, footerH);

  ctx.save();
  ctx.setLineDash([8, 6]);
  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(OUTER_PAD + 36, footerY);
  ctx.lineTo(OUTER_PAD + INNER_W - 36, footerY);
  ctx.stroke();
  ctx.restore();

  const leftInfoX = OUTER_PAD + 40;
  ctx.fillStyle = '#0F766E';
  ctx.font = `900 26px ${FONT_FAMILY}`;
  ctx.textBaseline = 'alphabetic';
  ctx.fillText('雙軌可讀取數位空檔名片', leftInfoX, footerY + 72);

  ctx.fillStyle = '#475569';
  ctx.font = `500 22px ${FONT_FAMILY}`;
  ctx.fillText('• 本圖檔內嵌完整 PNG Metadata 結構化資料', leftInfoX, footerY + 120);
  ctx.fillText('• 右側附高容錯 QR Code，壓縮轉圖仍可自動還原', leftInfoX, footerY + 158);
  ctx.fillText('• 可直接批次上傳至彙整系統一鍵產出派案 Excel / CSV', leftInfoX, footerY + 196);

  const now = new Date();
  const dateStr = `${now.getFullYear()}/${String(now.getMonth() + 1).padStart(2, '0')}/${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  ctx.fillStyle = '#94A3B8';
  ctx.font = `500 20px ${FONT_FAMILY}`;
  ctx.fillText(`製表時間：${dateStr}`, leftInfoX, footerY + 266);

  const qrBoxSize = 276;
  const qrBoxX = OUTER_PAD + INNER_W - qrBoxSize - 36;
  const qrBoxY = footerY + 22;
  roundRectPath(ctx, qrBoxX, qrBoxY, qrBoxSize, qrBoxSize, 14);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 2;
  ctx.stroke();

  if (qrRes.ok && qrRes.qr) {
    const count = qrRes.qr.getModuleCount();
    const cell = Math.floor((qrBoxSize - 40) / count);
    const actualSize = cell * count;
    const offsetX = qrBoxX + Math.floor((qrBoxSize - actualSize) / 2);
    const offsetY = qrBoxY + Math.floor((qrBoxSize - actualSize) / 2);
    ctx.fillStyle = '#000000';
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (qrRes.qr.isDark(r, c)) {
          ctx.fillRect(offsetX + c * cell, offsetY + r * cell, cell, cell);
        }
      }
    }
  } else {
    ctx.fillStyle = '#DC2626';
    ctx.font = `700 22px ${FONT_FAMILY}`;
    ctx.textAlign = 'center';
    ctx.fillText('資料超過 QR 上限', qrBoxX + qrBoxSize / 2, qrBoxY + qrBoxSize / 2 - 10);
    ctx.font = `500 18px ${FONT_FAMILY}`;
    ctx.fillText('僅保留 Metadata', qrBoxX + qrBoxSize / 2, qrBoxY + qrBoxSize / 2 + 24);
    ctx.textAlign = 'left';
  }

  ctx.fillStyle = '#64748B';
  ctx.font = `700 17px ${FONT_FAMILY}`;
  ctx.textAlign = 'center';
  ctx.fillText('備援還原 QR Code', qrBoxX + qrBoxSize / 2, qrBoxY + qrBoxSize + 22);
  ctx.textAlign = 'left';
  ctx.restore();

  if (!qrRes.ok) {
    return { ok: false, level: 'error', payloadLen: qrPayload.length, ec: null };
  }
  if (qrPayload.length > 550) {
    return { ok: true, level: 'warn', payloadLen: qrPayload.length, ec: qrRes.ec };
  }
  return { ok: true, level: 'ok', payloadLen: qrPayload.length, ec: qrRes.ec };
}
