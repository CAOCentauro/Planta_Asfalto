/**
 * Reporte General: las cuentas, leer el Excel que se sube y armar el Excel que se baja.
 * Lo usa reporte_general.html (y los tests). Nada aquí habla con el servidor.
 *
 * Cuenta de un cliente = cargos − pagos, como el Excel de Abi (A CUENTA y TOTAL), sin aplicar a cada conciliación.
 *   Cargos: los capturados + producciones de planta del nombre ligado + conciliaciones de viajes de sus obras
 *           (estos dos, desde la fecha "inicio" del cliente). Van sin IVA.
 *   Un monto que incluye IVA (pago con factura) cuenta monto / (1 + %IVA): 200,000 al 16% → 172,413.79.
 */
const RG = (() => {
  const NEG = { planta:'Planta', sindicatos:'COCOIN', viajes:'Viajes locales', otros:'Otros' };
  const ORDEN = ['planta', 'sindicatos', 'viajes', 'otros'];
  const TOL = 0.5;
  const r2 = v => Math.round((Number(v) || 0) * 100) / 100;
  const clave = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();
  const cuenta = (monto, iva, pct) => iva ? r2(monto / (1 + (Number(pct) || 0) / 100)) : r2(monto);
  const F10 = s => String(s || '').slice(0, 10);

  // ── Cuentas ──────────────────────────────────────────
  // datos = { clientes, movs, sistema:{ producciones, conciliaciones } } (lo que da rg_datos); corte = 'yyyy-mm-dd'
  // De qué cliente es cada movimiento: los del Reporte general por cliente_id; los capturados en Planta por el
  // nombre ligado (nombre_planta); los de Viajes por la obra o, si no dice obra, por el cliente de sus obras.
  function duenos(datos) {
    const cs = (datos.clientes || []).filter(c => c.estado !== 'BAJA'), sis = datos.sistema || {};
    const porPlanta = {}, porObra = {}, porCliObra = {};
    cs.forEach(c => {
      if (c.nombre_planta) porPlanta[clave(c.nombre_planta)] = c.id;
      (c.obras || []).forEach(o => porObra[clave(o)] = c.id);
    });
    (sis.obras || []).concat(sis.conciliaciones || []).forEach(o => {
      const id = porObra[clave(o.obra)];
      if (id && o.cliente && !porCliObra[clave(o.cliente)]) porCliObra[clave(o.cliente)] = id;
    });
    const d = {};
    (datos.movs || []).forEach(m => {
      d[m.id] = !m.area ? m.cliente_id
        : m.area === 'planta' ? porPlanta[clave(m.cliente_txt)] || ''
        : m.area === 'viajes' ? (m.obra && porObra[clave(m.obra)]) || porCliObra[clave(m.cliente_txt)] || '' : '';
    });
    return d;
  }
  const AREA = { planta:'Planta', viajes:'Viajes' };

  function calcular(datos, corte) {
    const sis = datos.sistema || {}, dueno = duenos(datos);
    const clientes = (datos.clientes || []).filter(c => c.estado !== 'BAJA').map(c => {
      const desde = c.inicio || '';
      const dentro = f => f && (!corte || f <= corte);
      const lineas = [];
      // Lo capturado en Planta o Viajes cuenta desde la fecha "desde", igual que sus producciones y conciliaciones
      (datos.movs || []).filter(m => dueno[m.id] === c.id && m.estado !== 'ANULADO' && dentro(F10(m.fecha)) && (!m.area || F10(m.fecha) >= desde))
        .forEach(m => lineas.push({ ...m, fecha:F10(m.fecha), auto:false,
          concepto:m.area ? `${m.concepto || 'Pago'} ${m.id} · capturado en ${AREA[m.area] || m.area}` : m.concepto }));
      if (c.nombre_planta) (sis.producciones || []).filter(p => p.cliente === c.nombre_planta && F10(p.fecha) >= desde && dentro(F10(p.fecha)))
        .forEach(p => lineas.push({ id:'P|' + p.id_prod, fecha:F10(p.fecha), tipo:'CARGO', auto:'planta', referencia:p.id_prod,
          concepto:`Producción ${p.id_prod} · ${fmtN(p.tons)} t`, monto:r2(p.importe), iva:false, iva_pct:0, cuenta:r2(p.importe) }));
      const obras = new Set((c.obras || []).map(clave));
      if (obras.size) (sis.conciliaciones || []).filter(x => obras.has(clave(x.obra)) && F10(x.hasta) >= desde && dentro(F10(x.hasta)))
        .forEach(x => lineas.push({ id:`V|${x.n}|${x.obra}`, fecha:F10(x.hasta), tipo:'CARGO', auto:'viajes', referencia:'CONC ' + x.n,
          concepto:`Conciliación ${x.n} · ${x.obra} (${fCorta(x.desde)} al ${fCorta(x.hasta)})`, monto:r2(x.importe), iva:false, iva_pct:0, cuenta:r2(x.importe) }));
      lineas.sort((a, b) => (a.tipo === b.tipo ? 0 : a.tipo === 'CARGO' ? -1 : 1) || a.fecha.localeCompare(b.fecha) || String(a.id).localeCompare(String(b.id)));
      const cargos = r2(lineas.filter(l => l.tipo === 'CARGO').reduce((s, l) => s + l.cuenta, 0));
      const pagos = r2(lineas.filter(l => l.tipo === 'PAGO').reduce((s, l) => s + l.cuenta, 0));
      return { ...c, lineas, cargos, pagos, saldo:r2(cargos - pagos) };
    });
    const suma = lista => ({ n:lista.length, cargos:r2(lista.reduce((s, c) => s + c.cargos, 0)),
      pagos:r2(lista.reduce((s, c) => s + c.pagos, 0)), saldo:r2(lista.reduce((s, c) => s + c.saldo, 0)) });
    const vivos = clientes.filter(c => !c.vencida), vencidos = clientes.filter(c => c.vencida);
    const negocios = {};
    ORDEN.forEach(k => {
      const cs = vivos.filter(c => c.negocio === k).sort(porGrupo);
      const grupos = [...new Set(cs.map(c => c.grupo).filter(Boolean))].map(g => ({ grupo:g, ...suma(cs.filter(c => c.grupo === g)) }));
      negocios[k] = { nombre:NEG[k], clientes:cs, grupos, ...suma(cs) };
    });
    return { corte, clientes, negocios, total:suma(vivos), vencida:{ clientes:vencidos.sort((a, b) => ORDEN.indexOf(a.negocio) - ORDEN.indexOf(b.negocio) || porGrupo(a, b)), ...suma(vencidos) },
             general:suma(clientes) };
  }
  const porGrupo = (a, b) => (a.grupo || '~').localeCompare(b.grupo || '~') || a.nombre.localeCompare(b.nombre);

  // Lo del sistema que no está ligado a ningún cliente del reporte (para avisar en Clientes)
  function sinLigar(datos) {
    const cs = (datos.clientes || []).filter(c => c.estado !== 'BAJA');
    const planta = new Set(cs.map(c => c.nombre_planta).filter(Boolean));
    const obras = new Set(cs.flatMap(c => (c.obras || []).map(clave)));
    const sis = datos.sistema || {};
    const p = {};
    (sis.producciones || []).filter(x => !planta.has(x.cliente)).forEach(x => { p[x.cliente] = r2((p[x.cliente] || 0) + x.importe); });
    const v = {};
    (sis.conciliaciones || []).filter(x => !obras.has(clave(x.obra))).forEach(x => { v[x.obra] = v[x.obra] || { obra:x.obra, cliente:x.cliente, importe:0 }; v[x.obra].importe = r2(v[x.obra].importe + x.importe); });
    // Pagos capturados en Planta o Viajes que no caen en ningún cliente del reporte
    const dueno = duenos(datos), pagos = {};
    (datos.movs || []).filter(m => m.area && !dueno[m.id] && m.estado !== 'ANULADO').forEach(m => {
      const k = (AREA[m.area] || m.area) + ' · ' + (m.cliente_txt || m.obra);
      pagos[k] = r2((pagos[k] || 0) + (m.tipo === 'PAGO' ? m.cuenta : -m.cuenta));
    });
    return { planta:Object.entries(p).map(([cliente, importe]) => ({ cliente, importe })).sort((a, b) => a.cliente.localeCompare(b.cliente)),
             viajes:Object.values(v).sort((a, b) => a.obra.localeCompare(b.obra)),
             pagos:Object.entries(pagos).map(([de, importe]) => ({ de, importe })).sort((a, b) => a.de.localeCompare(b.de)) };
  }

  // ── Leer el Excel que se sube ─────────────────────────
  // filas: arreglo de renglones; cada renglón [A, B, C, D, E, …] con números, textos, Date o null
  // (las celdas que son parte de una combinación, salvo la primera, llegan en null).
  // Fecha: también si viene de otra ventana (instanceof Date no sirve entre ventanas)
  const esFecha = v => Object.prototype.toString.call(v) === '[object Date]' && !isNaN(v);
  const txt = v => v == null ? '' : esFecha(v) ? '' : String(v).trim();
  const esNum = v => typeof v === 'number' && isFinite(v);
  const iso = d => d.toISOString().slice(0, 10);
  const vacio = r => !r || r.every(v => v == null || (typeof v === 'string' && !v.trim()));
  // "A/C 05/06/26" → 2026-06-05
  const fechaTexto = s => { const m = String(s || '').match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/); if (!m) return '';
    const y = m[3].length === 2 ? '20' + m[3] : m[3]; return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; };
  function negocioDe(seccion) {
    const s = clave(seccion);
    if (/PLANTA|ASFALTO/.test(s)) return 'planta';
    if (/COCOIN|SINDICAT|PUEBLA|MANZANILLO|COLIMA/.test(s)) return 'sindicatos';
    if (/LOCAL|SUCOSA|VIAJE|ACARREO|FLETE/.test(s)) return 'viajes';
    return 'otros';
  }
  // Un abono que se anotó ya dividido entre 1.16 (129,310.34): se sube como lo que llegó (150,000 con factura)
  function ivaDetectado(x) {
    if (!esNum(x) || Number.isInteger(x)) return null;
    const con = x * 1.16, redondo = Math.round(con / 10) * 10;
    return Math.abs(con - redondo) < 0.03 ? redondo : null;
  }

  // Formato del reporte de Abi: secciones (PLANTA, COCOIN, LOCALES…), un bloque por cliente con encabezado
  // (A CUENTA / TOTAL), cargos en TOTAL (o TOTAL C/IVA y S/IVA), pagos en A CUENTA, y renglones de TOTALES.
  function leerReporte(nombreHoja, filas, hoy) {
    const vencida = /VENCIDA/i.test(nombreHoja);
    let fechaHoja = '', seccion = '', cli = null, cIva = false, cerrable = false, total = null;
    const clientes = [], avisos = [], omitidos = [];
    const nuevo = (nombre, i) => {
      nombre = txt(nombre).replace(/\s+/g, ' ').toUpperCase();
      const neg = negocioDe(seccion), sec = clave(seccion);
      cli = { nombre, negocio:neg, grupo:/^(PLANTA|LOCALES?|SINDICATOS?|COCOIN|OTROS|VIAJES( LOCALES)?|REPORTE GENERAL|CARTERA VENCIDA)$/.test(sec) ? '' : sec, vencida, movs:[], fila:i + 1 };
      clientes.push(cli);
      return cli;
    };
    filas.forEach((r, i) => {
      r = r || [];
      const [a, b, c, d, e] = [0, 1, 2, 3, 4].map(k => r[k] == null ? null : r[k]);
      const A = txt(a).toUpperCase().replace(/\s+/g, ' ');
      const fila = i + 1;
      if (/FECHA DE (ACTUALIZACI|CORTE)/.test(clave(A))) { const f = r.find(esFecha); if (f) fechaHoja = iso(f); return; }
      if (vacio(r)) { if (cli) cli.hueco = true; if (cerrable) { cli = null; cerrable = false; } return; }
      if (/\bTOTAL/.test(clave(A))) {                                                 // TOTALES, TOTAL FINAL, … TOTAL
        // Lo que dice el Excel del cliente (para la hoja VERIFICACIÓN): sus TOTALES o el último saldo pegado a sus renglones
        if (cli && !cli.hueco && clave(A) === 'TOTALES') {
          const car = cIva ? (esNum(e) ? e : esNum(d) ? cuenta(d, true, 16) : null) : esNum(d) ? d : null;
          if (car != null) cli.excel = { valor:r2(car - (esNum(c) ? c : 0)), fila };
        } else if (cli && !cli.hueco && esNum(d)) cli.excel = { valor:r2(d), fila };
        else if (esNum(d)) total = { valor:r2(d), fila, texto:A };                     // total de la hoja (el último)
        // En TOTALES, lo que dice el Excel tiene que dar lo mismo que los renglones que se tomaron
        if (cli && clave(A) === 'TOTALES') {
          const suma = (t, k) => r2(cli.movs.filter(m => m.tipo === t).reduce((s, m) => s + m[k], 0));
          if (esNum(c) && Math.abs(c - suma('PAGO', 'cuenta')) > TOL) avisos.push(`${cli.nombre}: en el renglón ${fila} el Excel dice A CUENTA ${fmtN(c)} y los pagos que se tomaron suman ${fmtN(suma('PAGO', 'cuenta'))}`);
          if (esNum(d) && Math.abs(d - suma('CARGO', cIva ? 'monto' : 'cuenta')) > TOL) avisos.push(`${cli.nombre}: en el renglón ${fila} el Excel dice TOTAL ${fmtN(d)} y los cargos que se tomaron suman ${fmtN(suma('CARGO', cIva ? 'monto' : 'cuenta'))}`);
        }
        cerrable = true; return;
      }
      const encabezado = [c, d, e].some(v => !esNum(v) && /TOTAL|CUENTA/i.test(txt(v)));
      if (!A && b == null) {                                                         // subtotal (solo la fórmula) o "TOTAL" en C
        if (cli && !cli.hueco && esNum(d)) cli.excel = { valor:r2(d), fila };
        cerrable = true; return;
      }
      if (encabezado) { nuevo(A || txt(b), i); cIva = /C\/?\s*IVA/i.test(txt(d)) && /S\/?\s*IVA/i.test(txt(e)); cerrable = false; return; }
      const nums = [b, c, d, e].some(esNum) || esFecha(b);
      if (A && !nums && !txt(b) && [c, d, e].every(v => v == null || txt(v) === '')) { seccion = A; cli = null; cerrable = false; return; }   // sección
      const fecha = esFecha(b) ? iso(b) : fechaTexto(b) || fechaHoja || hoy;
      const fechaDe = esFecha(b) ? 'excel' : fechaTexto(b) ? 'texto' : '';             // '' = el renglón no tiene fecha
      const ref = esFecha(b) || esNum(b) || fechaTexto(b) ? '' : txt(b);
      let cargo = null, iva = false;
      if (cIva && esNum(d)) { cargo = d; iva = true; }
      else if (esNum(d)) cargo = d;
      else if (esNum(e)) cargo = e;
      if (cargo != null) {
        if (!cli) nuevo(A, i);                                                        // un cliente de un solo renglón (nombre y saldo)
        const m = { fila, tipo:'CARGO', fecha, fechaDe, concepto:A || ref || 'Cargo', referencia:A ? ref : '', monto:r2(cargo), iva, iva_pct:iva ? 16 : 0 };
        if (iva && esNum(e)) m.sIva = e;
        const extra = [b, c].filter(esNum);
        m.extra = extra;
        if (extra.length) m.notas = 'En el Excel: ' + extra.map(fmtN).join(' y ');
        if (iva && esNum(e) && Math.abs(cuenta(d, true, 16) - e) > 0.05) avisos.push(`Renglón ${fila}: el TOTAL S/IVA (${fmtN(e)}) no es C/IVA ÷ 1.16`);
        m.cuenta = cuenta(m.monto, m.iva, m.iva_pct);
        cli.movs.push(m); cli.hueco = false;
        cerrable = false;
        return;
      }
      if (esNum(c)) {
        if (!cli) { avisos.push(`Renglón ${fila}: hay un pago (${fmtN(c)}) sin cliente arriba; no se toma`); omitidos.push({ fila, texto:A || txt(b) }); return; }
        const con = ivaDetectado(c);
        const m = { fila, tipo:'PAGO', fecha, fechaDe, concepto:A || ref || 'Pago', referencia:A ? ref : '', monto:con ? con : r2(c), iva:!!con, iva_pct:con ? 16 : 0, excel:r2(c) };
        if (con) m.nota_iva = `En el Excel decía ${fmtN(c)} (ya dividido entre 1.16)`;
        m.cuenta = con ? r2(c) : cuenta(m.monto, false, 0);
        cli.movs.push(m); cli.hueco = false;
        cerrable = false;
        return;
      }
      if (cli && A) { avisos.push(`Renglón ${fila}: «${A}» no tiene monto; no se toma`); omitidos.push({ fila, texto:A }); }
    });
    return { hoja:nombreHoja, fecha:fechaHoja, clientes:clientes.filter(c => c.movs.length && c.nombre), avisos, omitidos, total };
  }

  // Formato de la plantilla: hoja MOVIMIENTOS (y CLIENTES, opcional) con encabezados en el primer renglón
  const FORMAS = ['Transferencia', 'Efectivo', 'Cheque', 'Depósito', 'Otro'];   // igual que FORMAS_PAGO de Pagos.gs (el simulador lo revisa)
  const formaDe = t => FORMAS.find(f => clave(f) === clave(t)) || null;          // "transferencia", "DEPOSITO" → la del sistema
  const COLS_PLANTILLA = ['CLIENTE', 'FECHA', 'TIPO', 'CONCEPTO', 'REFERENCIA', 'MONTO', 'INCLUYE IVA', '% IVA', 'FORMA DE PAGO', 'NOTAS'];
  const COLS_PLANTILLA_CLI = ['CLIENTE', 'NEGOCIO', 'GRUPO', 'CARTERA VENCIDA'];
  function leerPlantilla(filasMovs, filasCli, hoy) {
    const idx = (enc, n) => enc.findIndex(h => clave(h).replace(/[^A-Z% ]/g, '') === clave(n).replace(/[^A-Z% ]/g, ''));
    const avisos = [], errores = [], porNombre = {};
    const cli = nombre => porNombre[clave(nombre)] = porNombre[clave(nombre)] || { nombre:txt(nombre).toUpperCase().replace(/\s+/g, ' ').trim(), negocio:'otros', grupo:'', vencida:false, movs:[] };   // con sus acentos
    if (filasCli && filasCli.length) {
      const enc = (filasCli[0] || []).map(txt);
      const k = Object.fromEntries(COLS_PLANTILLA_CLI.map(n => [n, idx(enc, n)]));
      filasCli.slice(1).forEach(r => {
        if (vacio(r) || !txt(r[k.CLIENTE])) return;
        const c = cli(r[k.CLIENTE]);
        const neg = clave(r[k.NEGOCIO]);
        c.negocio = Object.keys(NEG).find(x => clave(NEG[x]) === neg || x.toUpperCase() === neg) || negocioDe(neg);
        if (k.GRUPO >= 0) c.grupo = clave(r[k.GRUPO]);
        c.vencida = /^S/i.test(txt(r[k['CARTERA VENCIDA']]));
      });
    }
    const enc = (filasMovs[0] || []).map(txt);
    const k = Object.fromEntries(COLS_PLANTILLA.map(n => [n, idx(enc, n)]));
    ['CLIENTE', 'FECHA', 'TIPO', 'MONTO'].forEach(n => { if (k[n] < 0) avisos.push(`Falta la columna ${n} en MOVIMIENTOS`); });
    if (avisos.length) return { hoja:'MOVIMIENTOS', clientes:[], avisos };
    filasMovs.slice(1).forEach((r, i) => {
      if (vacio(r)) return;
      const fila = i + 2, v = n => k[n] >= 0 ? r[k[n]] : null;
      const nombre = txt(v('CLIENTE')), tipo = /^P/i.test(txt(v('TIPO'))) ? 'PAGO' : /^C/i.test(txt(v('TIPO'))) ? 'CARGO' : '';
      const monto = esNum(v('MONTO')) ? v('MONTO') : parseFloat(String(v('MONTO') || '').replace(/[$,\s]/g, ''));
      const f = v('FECHA'), fecha = esFecha(f) ? iso(f) : /^\d{4}-\d{2}-\d{2}/.test(txt(f)) ? txt(f).slice(0, 10) : fechaTexto(f);
      const falta = [!nombre && 'cliente', !tipo && 'tipo (CARGO o PAGO)', !fecha && 'fecha', !(monto > 0) && 'monto'].filter(Boolean);
      const quien = `Renglón ${fila}${nombre ? ' (' + nombre + ')' : ''}`;
      if (falta.length) { errores.push(`${quien}: falta ${falta.join(', ')}`); return; }
      const fTxt = tipo === 'PAGO' ? txt(v('FORMA DE PAGO')) : '', forma = fTxt ? formaDe(fTxt) : '';
      if (forma == null) { errores.push(`${quien}: la forma de pago «${fTxt}» no existe; usa ${FORMAS.slice(0, -1).join(', ')} u ${FORMAS[FORMAS.length - 1]}, o déjala vacía`); return; }
      const iva = /^S/i.test(txt(v('INCLUYE IVA'))), pct = iva ? (esNum(v('% IVA')) ? (v('% IVA') < 1 ? v('% IVA') * 100 : v('% IVA')) : 16) : 0;
      const m = { fila, tipo, fecha, concepto:txt(v('CONCEPTO')) || (tipo === 'PAGO' ? 'Pago' : 'Cargo'), referencia:txt(v('REFERENCIA')),
                  monto:r2(monto), iva, iva_pct:r2(pct), forma, notas:txt(v('NOTAS')) };
      m.cuenta = cuenta(m.monto, m.iva, m.iva_pct);
      cli(nombre).movs.push(m);
    });
    return { hoja:'MOVIMIENTOS', clientes:Object.values(porNombre).filter(c => c.movs.length), avisos, errores };
  }

  // ── Revisar el reporte antes de subirlo (la primera vez) ──
  // El reporte de Abi se convierte en la plantilla sin adivinar: lo que no está claro queda marcado en REVISAR
  // (pocas palabras) para que ella lo confirme, y la hoja VERIFICACIÓN compara cada cliente con lo que dice su Excel.
  const REV = { fecha:'Falta fecha', fechaTxt:'Confirma fecha', ivaProb:'Probable pago con IVA', iva:'Revisa IVA', monto:'Confirma monto' };
  // Fecha sugerida desde el concepto: "DEL 07 AL 12 DE SEPTIEMBRE" → 12-sep, "(02/09 Y 12/09)" → 12-sep (año de la hoja)
  const MES_TXT = ['ENE', 'FEB', 'MAR', 'ABR', 'MAY', 'JUN', 'JUL', 'AGO', 'SEP', 'OCT', 'NOV', 'DIC'];
  function fechaConcepto(texto, fechaHoja) {
    const t = clave(texto).replace(/[(),.]/g, ' ');
    let dia = 0, mes = 0, m;
    const re = /\b(\d{1,2})(?: DE)? ([A-Z]{3,})|\b(\d{1,2})\/(\d{1,2})\b(?!\/)/g;
    while ((m = re.exec(t))) {
      if (m[2]) { const k = MES_TXT.indexOf(/^AG[ST]/.test(m[2]) ? 'AGO' : m[2].slice(0, 3)); if (k >= 0) { dia = +m[1]; mes = k + 1; } }
      else { dia = +m[3]; mes = +m[4]; }
    }
    if (!(dia >= 1 && dia <= 31 && mes >= 1 && mes <= 12) || !fechaHoja) return '';
    let y = +fechaHoja.slice(0, 4);
    const f = a => `${a}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
    if (f(y) > fechaHoja) y--;
    return f(y);
  }
  // Listas para elegir en el Excel (TIPO, INCLUYE IVA, FORMA DE PAGO; en CLIENTES, NEGOCIO y CARTERA VENCIDA)
  function listasExcel(ws, cols) {
    const L = { 'TIPO':['CARGO', 'PAGO'], 'INCLUYE IVA':['SI', 'NO'], 'FORMA DE PAGO':FORMAS,
                'NEGOCIO':ORDEN.map(k => NEG[k]), 'CARTERA VENCIDA':['SI', 'NO'] };
    cols.forEach((h, i) => {
      if (!L[h]) return;
      const col = String.fromCharCode(65 + i);
      ws.dataValidations.add(`${col}2:${col}3000`, { type:'list', allowBlank:true, formulae:[`"${L[h].join(',')}"`],
        showErrorMessage:true, errorStyle:'stop', errorTitle:h, error:'Elige una de la lista: ' + L[h].join(', ') });
    });
  }
  function revisarReporte(hojas, hoy) {
    const leidas = hojas.map(h => ({ h, x:leerReporte(h.nombre, h.filas, hoy) }));
    const clientes = [];
    leidas.forEach(({ h, x }) => x.clientes.forEach(c => clientes.push({ nombre:c.nombre, negocio:c.negocio, grupo:c.grupo, vencida:c.vencida,
      hoja:h.nombre, excel:c.excel || null, movs:c.movs.map(m => {
        const rev = [], sug = m.fechaDe ? '' : fechaConcepto(m.concepto + ' ' + m.referencia, x.fecha);
        if (!m.fechaDe && !sug) rev.push(REV.fecha); else if (m.fechaDe === 'texto' || sug) rev.push(REV.fechaTxt);
        let monto = m.monto, iva = m.iva, pct = m.iva_pct;
        if (m.tipo === 'PAGO') {
          monto = m.excel; iva = false; pct = 0;                                      // tal como lo dice el Excel
          if (ivaDetectado(m.excel)) rev.push(REV.ivaProb);
          else if (/FACTURA/.test(clave(m.concepto))) rev.push(REV.iva);
        } else {
          if (m.iva && m.sIva != null && Math.abs(cuenta(m.monto, true, 16) - m.sIva) > 0.05) rev.push(REV.iva);
          if ((m.extra || []).length === 2 && Math.abs(m.extra[0] * m.extra[1] - m.monto) > 0.5) rev.push(REV.monto);
        }
        return { tipo:m.tipo, fecha:m.fechaDe ? m.fecha : sug, concepto:m.concepto, referencia:m.referencia, monto, iva, iva_pct:pct,
                 notas:m.notas || '', revisar:rev.join(' · '), origen:`${h.nombre} renglón ${m.fila}`, cuenta:cuenta(monto, iva, pct) };
      }) })));
    return { clientes, hojas:leidas.map(({ h, x }) => ({ nombre:h.nombre, total:x.total, omitidos:x.omitidos })),
             porRevisar:clientes.reduce((s, c) => s + c.movs.filter(m => m.revisar).length, 0),
             sinFecha:clientes.reduce((s, c) => s + c.movs.filter(m => !m.fecha).length, 0),
             renglones:clientes.reduce((s, c) => s + c.movs.length, 0) };
  }
  function libroRevision(ExcelJS, rev) {
    const libro = new ExcelJS.Workbook();
    libro.calcProperties.fullCalcOnLoad = true;
    const amarillo = relleno(COLOR.amarillo), negritas = { bold:true };
    const ws = libro.addWorksheet('MOVIMIENTOS', { views:[{ state:'frozen', ySplit:1 }] });
    const cols = ['REVISAR', ...COLS_PLANTILLA, 'DE DÓNDE SALE', 'CUENTA SIN IVA'];
    ws.columns = cols.map((h, i) => ({ header:h, width:[22, 34, 12, 9, 44, 14, 15, 12, 7, 15, 30, 26, 15][i] }));
    ws.getRow(1).font = negritas;
    rev.clientes.forEach(c => c.movs.forEach(m => {
      const n = ws.rowCount + 1;
      const row = ws.addRow([m.revisar, c.nombre, m.fecha ? fechaX(m.fecha) : null, m.tipo, m.concepto, m.referencia, m.monto,
        m.iva ? 'SI' : 'NO', m.iva ? m.iva_pct : null, '', m.notas, m.origen,
        { formula:`IF(LEFT(UPPER(H${n}),1)="S",G${n}/(1+IF(I${n}="",16,IF(I${n}<1,I${n}*100,I${n}))/100),G${n})`, result:m.cuenta }]);
      if (m.revisar) row.getCell(1).fill = amarillo;
      if (!m.fecha) row.getCell(3).fill = amarillo;
    }));
    ws.getColumn(3).numFmt = 'dd/mm/yyyy'; ws.getColumn(7).numFmt = FMT; ws.getColumn(13).numFmt = FMT;
    listasExcel(ws, cols);
    ws.autoFilter = { from:'A1', to:`M${ws.rowCount}` };
    const wc = libro.addWorksheet('CLIENTES');
    wc.columns = COLS_PLANTILLA_CLI.map((h, i) => ({ header:h, width:[40, 18, 18, 16][i] }));
    wc.getRow(1).font = negritas;
    rev.clientes.forEach(c => wc.addRow([c.nombre, NEG[c.negocio] || 'Otros', c.grupo, c.vencida ? 'SI' : 'NO']));
    listasExcel(wc, COLS_PLANTILLA_CLI);
    // Verificación: lo que dice el Excel contra lo que suman los renglones (con fórmulas: se recalcula al corregir)
    const wv = libro.addWorksheet('VERIFICACIÓN', { views:[{ state:'frozen', ySplit:1 }] });
    wv.columns = ['HOJA', 'CLIENTE', 'SEGÚN TU EXCEL', 'RENGLÓN', 'CARGOS', 'ABONOS', 'SALDO', 'DIFERENCIA', 'REVISAR']
      .map((h, i) => ({ header:h, width:[18, 40, 16, 10, 16, 16, 16, 14, 20][i] }));
    wv.getRow(1).font = negritas;
    const sumar = (n, t) => `SUMIFS(MOVIMIENTOS!$M:$M,MOVIMIENTOS!$B:$B,$B${n},MOVIMIENTOS!$D:$D,"${t}")`;
    const revF = n => ({ formula:`IF(C${n}="","Sin total en Excel",IF(ABS(H${n})>1,"No cuadra",""))` });
    rev.hojas.forEach(h => {
      const ini = wv.rowCount + 1;
      rev.clientes.filter(c => c.hoja === h.nombre).forEach(c => {
        const n = wv.rowCount + 1;
        const car = r2(c.movs.filter(m => m.tipo === 'CARGO').reduce((s, m) => s + m.cuenta, 0));
        const abo = r2(c.movs.filter(m => m.tipo === 'PAGO').reduce((s, m) => s + m.cuenta, 0));
        const dif = c.excel ? r2(car - abo - c.excel.valor) : null;
        const row = wv.addRow([h.nombre, c.nombre, c.excel ? c.excel.valor : null, c.excel ? c.excel.fila : null,
          { formula:sumar(n, 'CARGO'), result:car }, { formula:sumar(n, 'PAGO'), result:abo }, { formula:`E${n}-F${n}`, result:r2(car - abo) },
          { formula:`IF(C${n}="","",G${n}-C${n})`, result:dif == null ? '' : dif },
          { ...revF(n), result:!c.excel ? 'Sin total en Excel' : Math.abs(dif) > 1 ? 'No cuadra' : '' }]);
        if (!c.excel || Math.abs(dif) > 1) row.getCell(9).fill = amarillo;
      });
      const fin = wv.rowCount, n = fin + 1;
      const suma = r2(rev.clientes.filter(c => c.hoja === h.nombre).reduce((s, c) => s + c.movs.reduce((t, m) => t + (m.tipo === 'CARGO' ? m.cuenta : -m.cuenta), 0), 0));
      const dif = h.total ? r2(suma - h.total.valor) : null;
      const row = wv.addRow([h.nombre, 'TOTAL DE LA HOJA' + (h.total ? ` (${h.total.texto})` : ''), h.total ? h.total.valor : null, h.total ? h.total.fila : null, null, null,
        { formula:`SUM(G${ini}:G${fin})`, result:suma }, { formula:`IF(C${n}="","",G${n}-C${n})`, result:dif == null ? '' : dif },
        { ...revF(n), result:!h.total ? 'Sin total en Excel' : Math.abs(dif) > 1 ? 'No cuadra' : '' }]);
      row.font = negritas;
      if (!h.total || Math.abs(dif) > 1) row.getCell(9).fill = amarillo;
      wv.addRow([]);
    });
    const om = rev.hojas.flatMap(h => h.omitidos.map(o => [h.nombre, o.texto, null, o.fila, null, null, null, null, 'Sin monto']));
    if (om.length) { wv.addRow(['RENGLONES QUE NO SE TOMARON']).font = negritas; om.forEach(r => wv.addRow(r)); }
    [3, 5, 6, 7, 8].forEach(k => wv.getColumn(k).numFmt = FMT);
    const wl = libro.addWorksheet('CÓMO LLENARLA');
    wl.columns = [{ width:110 }];
    ['Esta es tu hoja del reporte general convertida a la plantilla. Revisa los renglones con algo en REVISAR (en amarillo).',
     'Falta fecha: pon la fecha del cargo o del pago. Sin fecha no se puede subir.',
     'Probable pago con IVA / Revisa IVA: si el pago llegó con factura, pon en MONTO lo que llegó, INCLUYE IVA = SI y % IVA = 16.',
     'FORMA DE PAGO (solo en pagos): elige de la lista (Transferencia, Efectivo, Cheque, Depósito u Otro) o déjala vacía.',
     'Confirma fecha: la fecha salió del concepto (el último día que dice); revisa que sea la correcta. Confirma monto: revisa la cuenta.',
     'VERIFICACIÓN: compara cada cliente con lo que dice tu Excel; se recalcula sola. "No cuadra" = hay que revisar ese cliente.',
     'Si cambias el nombre de un cliente, cámbialo igual en todos sus renglones y en CLIENTES.',
     'Cuando termines, sube este mismo archivo en Reporte general › Subir Excel.'].forEach(t => wl.addRow([t]));
    return libro;
  }

  // ── Excel que se baja (ExcelJS) ───────────────────────
  const FMT = '_-"$"* #,##0.00_-;\\-"$"* #,##0.00_-;_-"$"* "-"??_-;_-@_-';
  const COLOR = { seccion:'FFF4B183', cliente:'FFDDEBF7', total:'FFFFE699', cuenta:'FFE2EFDA', amarillo:'FFFFFF00', gran:'FFC6E0B4' };
  const relleno = c => ({ type:'pattern', pattern:'solid', fgColor:{ argb:c } });
  const fechaX = f => { const [y, m, d] = String(f).split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };

  function hojaCuentas(libro, titulo, corte, bloques, pieTotales) {
    const ws = libro.addWorksheet(titulo.slice(0, 31));
    ws.columns = [{ width:62 }, { width:14 }, { width:18 }, { width:18 }, { width:44 }];
    ws.mergeCells('A1:D1');
    Object.assign(ws.getCell('A1'), { value:titulo, font:{ bold:true, size:14 } });
    ws.getCell('A2').value = 'FECHA DE CORTE'; ws.getCell('B2').value = fechaX(corte); ws.getCell('B2').numFmt = 'dd/mm/yyyy';
    ['A2', 'B2'].forEach(k => { ws.getCell(k).fill = relleno(COLOR.amarillo); ws.getCell(k).font = { bold:true }; });
    let r = 4;
    const saldos = [];
    bloques.forEach(({ seccion, clientes }) => {
      if (!clientes.length) return;
      ws.mergeCells(`A${r}:D${r}`);
      Object.assign(ws.getCell(`A${r}`), { value:seccion.toUpperCase(), font:{ bold:true }, fill:relleno(COLOR.seccion) });
      r += 2;
      const filasSec = [];
      clientes.forEach(c => {
        const enc = ws.getRow(r);
        enc.values = [c.nombre + (c.grupo ? ` (${c.grupo})` : ''), 'REF / FECHA', 'A CUENTA', 'TOTAL'];
        enc.font = { bold:true };
        enc.getCell(1).fill = relleno(COLOR.cliente); enc.getCell(3).fill = relleno(COLOR.cuenta); enc.getCell(4).fill = relleno(COLOR.total);
        const r0 = ++r;
        c.lineas.forEach(l => {
          const fila = ws.getRow(r++);
          const nota = l.iva ? `${l.tipo === 'PAGO' ? 'Pagó' : 'Importe'} ${fmtM(l.monto)} con IVA (${fmtN(l.iva_pct)}%)` : '';
          fila.values = [l.concepto, l.tipo === 'PAGO' ? fechaX(l.fecha) : (l.referencia || fechaX(l.fecha)),
                         l.tipo === 'PAGO' ? l.cuenta : null, l.tipo === 'CARGO' ? l.cuenta : null,
                         [nota, l.auto ? 'del sistema' : '', l.notas || ''].filter(Boolean).join(' · ') || null];
          if (fila.getCell(2).value instanceof Date) fila.getCell(2).numFmt = 'dd/mm/yyyy';
        });
        const r1 = r - 1;
        const tot = ws.getRow(r);
        tot.values = ['TOTALES', null, { formula:r1 >= r0 ? `SUM(C${r0}:C${r1})` : '0', result:c.pagos }, { formula:r1 >= r0 ? `SUM(D${r0}:D${r1})` : '0', result:c.cargos }];
        tot.font = { bold:true };
        const sal = ws.getRow(r + 1);
        sal.values = [`${c.nombre} SALDO`, null, null, { formula:`D${r}-C${r}`, result:c.saldo }];
        sal.font = { bold:true }; sal.getCell(1).fill = relleno(COLOR.total); sal.getCell(4).fill = relleno(COLOR.total);
        filasSec.push(r + 1);
        r += 3;
      });
      const st = ws.getRow(r);
      st.values = [`TOTAL ${seccion.toUpperCase()}`, null, null, { formula:filasSec.map(x => 'D' + x).join('+'), result:r2(clientes.reduce((s, c) => s + c.saldo, 0)) }];
      st.font = { bold:true }; st.getCell(1).fill = relleno(COLOR.gran); st.getCell(4).fill = relleno(COLOR.gran);
      saldos.push({ seccion, fila:r });
      r += 3;
    });
    if (pieTotales && saldos.length) {
      const g = ws.getRow(r);
      g.values = [pieTotales, null, null, { formula:saldos.map(s => 'D' + s.fila).join('+'), result:r2(bloques.reduce((s, b) => s + b.clientes.reduce((x, c) => x + c.saldo, 0), 0)) }];
      g.font = { bold:true, size:12 }; g.getCell(1).fill = relleno(COLOR.gran); g.getCell(4).fill = relleno(COLOR.gran);
    }
    ws.getColumn(3).numFmt = FMT; ws.getColumn(4).numFmt = FMT;
    ws.views = [{ state:'frozen', ySplit:2 }];
    return ws;
  }

  // incluir: los negocios que van (las casillas de "Descargar Excel"); sin él, todos. res ya viene calculado solo con esos.
  function libroExcel(ExcelJS, res, incluir) {
    const libro = new ExcelJS.Workbook();
    libro.calcProperties.fullCalcOnLoad = true;          // que Excel recalcule las sumas al abrir
    const negs = ORDEN.filter(k => !incluir || incluir.includes(k));
    const bloques = negs.map(k => ({ seccion:NEG[k], clientes:res.negocios[k].clientes }));
    hojaCuentas(libro, 'REPORTE GENERAL', res.corte, bloques, 'TOTAL GENERAL (SIN CARTERA VENCIDA)');
    if (res.vencida.clientes.length)
      hojaCuentas(libro, 'CARTERA VENCIDA', res.corte, negs.map(k => ({ seccion:NEG[k], clientes:res.vencida.clientes.filter(c => c.negocio === k) })), 'TOTAL CARTERA VENCIDA');
    // Resumen por negocio y grupo
    const ws = libro.addWorksheet('RESUMEN');
    ws.columns = [{ width:36 }, { width:18 }, { width:18 }, { width:18 }];
    ws.addRow(['RESUMEN AL ' + fCorta(res.corte).toUpperCase()]).font = { bold:true, size:13 };
    ws.addRow([]);
    ws.addRow(['', 'CARGOS', 'PAGOS', 'SALDO']).font = { bold:true };
    negs.forEach(k => {
      const n = res.negocios[k];
      if (!n.n) return;
      ws.addRow([n.nombre, n.cargos, n.pagos, n.saldo]).font = { bold:true };
      n.grupos.forEach(g => ws.addRow(['   ' + g.grupo, g.cargos, g.pagos, g.saldo]));
    });
    ws.addRow(['TOTAL (SIN CARTERA VENCIDA)', res.total.cargos, res.total.pagos, res.total.saldo]).font = { bold:true };
    if (res.vencida.n) ws.addRow(['CARTERA VENCIDA', res.vencida.cargos, res.vencida.pagos, res.vencida.saldo]).font = { bold:true };
    ws.addRow(['TOTAL GENERAL', res.general.cargos, res.general.pagos, res.general.saldo]).font = { bold:true };
    [2, 3, 4].forEach(i => ws.getColumn(i).numFmt = FMT);
    return libro;
  }

  function libroPlantilla(ExcelJS) {
    const libro = new ExcelJS.Workbook();
    const ws = libro.addWorksheet('MOVIMIENTOS');
    ws.columns = COLS_PLANTILLA.map((h, i) => ({ header:h, width:[34, 13, 10, 44, 16, 16, 13, 8, 16, 30][i] }));
    ws.getRow(1).font = { bold:true };
    ws.addRow(['EJEMPLO CLIENTE', fechaX('2026-11-18'), 'CARGO', 'Conciliación 7 · semana del 9 al 14 nov', 'CONC 7', 120000, 'NO', '', '', 'Borra estos dos renglones de ejemplo']);
    ws.addRow(['EJEMPLO CLIENTE', fechaX('2026-11-20'), 'PAGO', 'Pago con factura', 'Factura A-123', 116000, 'SI', 16, 'Transferencia', 'Cuenta 100,000 para el saldo']);
    ws.getColumn(2).numFmt = 'dd/mm/yyyy'; ws.getColumn(6).numFmt = FMT;
    listasExcel(ws, COLS_PLANTILLA);
    const wc = libro.addWorksheet('CLIENTES');
    wc.columns = COLS_PLANTILLA_CLI.map((h, i) => ({ header:h, width:[34, 18, 18, 16][i] }));
    wc.getRow(1).font = { bold:true };
    wc.addRow(['EJEMPLO CLIENTE', 'Viajes locales', '', 'NO']);
    listasExcel(wc, COLS_PLANTILLA_CLI);
    const wl = libro.addWorksheet('CÓMO LLENARLA');
    wl.columns = [{ width:110 }];
    ['Un renglón por cada cargo (lo que se le cobra) o pago (lo que pagó).',
     'TIPO: CARGO o PAGO. MONTO: el número, sin signo de pesos.',
     'INCLUYE IVA: SI si el monto trae IVA (por ejemplo, un pago con factura). % IVA: 16, 8 u otro. El sistema cuenta el monto sin el IVA.',
     'Los cargos (conciliaciones, producciones) se escriben sin IVA, con INCLUYE IVA = NO.',
     'FORMA DE PAGO (solo en pagos): elige de la lista (Transferencia, Efectivo, Cheque, Depósito u Otro) o déjala vacía.',
     'CLIENTES (opcional): NEGOCIO puede ser Planta, Viajes locales, COCOIN u Otros. GRUPO: por ejemplo Puebla, Manzanillo o Colima (COCOIN).',
     'Si tienes el Excel del reporte general, súbelo y el sistema te lo regresa convertido a esta plantilla para revisar.'].forEach(t => wl.addRow([t]));
    return libro;
  }

  const fmtN = v => new Intl.NumberFormat('es-MX', { maximumFractionDigits:2 }).format(Number(v) || 0);
  const fmtM = v => '$' + new Intl.NumberFormat('es-MX', { minimumFractionDigits:2, maximumFractionDigits:2 }).format(Number(v) || 0);
  const fCorta = f => f ? new Date(F10(f) + 'T12:00:00').toLocaleDateString('es-MX', { day:'numeric', month:'short', year:'numeric' }) : '';

  return { NEG, ORDEN, TOL, r2, clave, cuenta, calcular, sinLigar, leerReporte, leerPlantilla, negocioDe, ivaDetectado,
           revisarReporte, libroRevision, REV, fechaConcepto, FORMAS, libroExcel, libroPlantilla, COLS_PLANTILLA, fmtN, fmtM, fCorta };
})();
if (typeof module !== 'undefined') module.exports = RG;
