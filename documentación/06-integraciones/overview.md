---
title: "Integraciones: visión general"
description: "Cómo se integra el sistema de un cliente con Boletéame: API REST /api/v1 con API keys e idempotencia, webhooks firmados, OpenAPI y /docs/api, servidor MCP /api/mcp para agentes; además Realtime y Storage para el panel."
keywords: [integraciones, API pública, /api/v1, API key, webhooks, OpenAPI, /docs/api, Realtime, Storage, Fase 11, MCP, servidor MCP, /api/mcp, agentes, Claude Code, Claude Desktop, Cursor, Fase 15]
related: ["02-guias/api-publica.md", "02-guias/servidor-mcp.md", "06-integraciones/api-keys.md", "06-integraciones/webhooks.md", "06-integraciones/realtime-y-storage.md", "07-referencia/ejemplos-de-codigo.md"]
source: ["supabase_saas_sii.sql §14 §18 §19", "PLAN-SAAS.md Fase 11", "PLAN-SAAS.md Fase 15", "apps/web/src/lib/api-publica.ts", "apps/web/src/lib/openapi-v1.ts"]
---

# Integraciones: visión general

> **Úsalo cuando:** el cliente quiere integrar su sistema con el SaaS.

**Estado (2026-11-19).** Fase 11 desplegada en producción (`169e2e5`); migraciones
`0018` (antes del deploy) y `0019` (después) aplicadas el 2026-11-19; Firewall de Vercel
con el límite por IP en `/api/v1/*`; criterio de aceptación **cumplido** el 2026-11-19
([guía](../02-guias/api-publica.md#criterio-de-aceptación-2026-11-19)).

| Mecanismo | Para qué | Quién | Detalle |
|---|---|---|---|
| **API REST** `https://boleteame.dev/api/v1` | Emitir boletas (de a una o en lote), listarlas, descargar XML y PDF, ver folios y pedirlos, ver envíos | El sistema del cliente, de servidor a servidor, con una API key | [API keys](api-keys.md), [guía](../02-guias/api-publica.md), página pública `/docs/api` |
| **Webhooks** | Enterarse sin consultar: el SII aceptó o rechazó una boleta, un envío quedó incierto, quedan pocos folios, avanza la certificación | Una URL https pública del cliente; firma HMAC-SHA256 | [webhooks](webhooks.md) |
| **Servidor MCP** `https://boleteame.dev/api/mcp` (Fase 15, en desarrollo) | Que el agente del cliente (Claude Code, Claude Desktop, Cursor…) emita y consulte boletas: las operaciones de la API como herramientas | El agente del cliente, con la misma API key (`Authorization: Bearer`) | [servidor MCP](../02-guias/servidor-mcp.md), sección «Usar con agentes (MCP)» de `/docs/api` |
| **OpenAPI 3.1** `/api/v1/openapi.json` | Generar clientes, importar en Postman o similares | Público | `lib/openapi-v1.ts` |
| Realtime y Storage | El panel en vivo y los archivos XML/PDF | Solo la app (sesión del usuario) | [Realtime y Storage](realtime-y-storage.md) |

Requisitos del plan: la API exige `planes.incluye_api` y los webhooks
`planes.incluye_webhooks` (hoy los planes `api` y `empresa`; [planes](../02-guias/planes-y-pagos.md)).
Si la organización baja a un plan sin API, las claves responden `403 plan_sin_api` y los
webhooks dejan de acumular entregas.

Flujo típico de un integrador:

1. Un administrador crea una API key de certificación (`sk_test_…`) en Configuración → API
   y un webhook en Configuración → Webhooks (guarda el secreto `whsec_…`).
2. El sistema emite con `POST /documentos` y una `Idempotency-Key` por venta. Si la
   conexión se corta, repite con la misma clave.
3. Recibe `documento.aceptado` (o `documento.rechazado`, `documento.incierto`) en su URL,
   verifica la firma y actualiza su venta. Para el estado actual consulta
   `GET /documentos/{id}`.
4. Terminada la certificación de la empresa, crea una clave de producción (`sk_live_…`).

Con un agente, el paso 2 lo hace el agente por el [servidor MCP](../02-guias/servidor-mcp.md):
`documentos_emitir` con `ensayo`, confirmación del usuario y emisión con la misma
`clave_idempotencia`. El MCP es otra puerta a la misma API: mismos alcances, idempotencia,
errores y plan. Sin OAuth por ahora (D9), así que no aparece como conector en claude.ai.
<!-- TODO-MCP: quitar «en desarrollo» de la tabla cuando la Fase 15 esté desplegada. -->

Cliente de ejemplo: `scripts/ejemplo-api/` ([ejemplos de código](../07-referencia/ejemplos-de-codigo.md)).
