# Webhook Idempotency Service

Servicio backend para recibir webhooks de forma **segura, idempotente y tolerante a fallos**. Expone una API HTTP que valida la autenticidad del emisor (HMAC), persiste eventos en PostgreSQL garantizando que no se reprocesen duplicados, y delega el procesamiento a un worker asíncrono con reintentos y dead-letter lógico.

## Qué problema resuelve

Los proveedores de webhooks suelen reenviar eventos (por timeouts, retries o fallos de red). Sin idempotencia, esto puede duplicar efectos de negocio (cobros, órdenes, notificaciones). Este servicio resuelve eso con:

- **Autenticidad**: solo acepta requests firmadas con HMAC-SHA256 (`X-Signature`).
- **Idempotencia estricta**: la `Idempotency-Key` se guarda en PostgreSQL con restricción `UNIQUE`; un reenvío con la misma key no se reprocesa ni se vuelve a encolar.
- **Procesamiento confiable**: la API encola el evento y responde rápido; un worker BullMQ lo procesa con reintentos y backoff exponencial.
- **Trazabilidad**: logs JSON con `eventId` y `traceId` en todo el ciclo.
- **Operación**: endpoint admin para consultar estado de eventos (PENDING/PROCESSING/COMPLETED/FAILED/DLQ).

## Stack

- **API**: Node.js + TypeScript + Express
- **Cola**: BullMQ + Redis
- **Base de datos**: PostgreSQL
- **Infra**: Dockerfile + Docker Compose

## Arquitectura

```mermaid
flowchart LR
    C[Proveedor / Cliente] -->|POST /webhooks/events\nX-Signature + Idempotency-Key| API[API Express]
    API -->|Verifica HMAC-SHA256\nsobre raw body| S{Firma válida?}
    S -- No --> R401[401 Invalid signature]
    S -- Sí --> DB[(PostgreSQL)]
    API -->|INSERT ... ON CONFLICT (idempotency_key) DO NOTHING| DB
    DB --> D{¿Evento nuevo?}
    D -- No --> R200[200 Duplicado\nno reprocesa]
    D -- Sí --> Q[(Redis / BullMQ)]
    API -->|Encola job por eventId| Q
    API --> R202[202 Accepted]
    Q --> W[Worker]
    W -->|PROCESSING / COMPLETED| DB
    W -->|Error transitorio\nretry + backoff exponencial| Q
    W -->|Agota reintentos\nFAILED -> DLQ| DB
    OP[Operador] -->|GET /admin/events| API
    API --> DB
```

## Flujo de procesamiento

1. El cliente envía `POST /webhooks/events` con body JSON, `X-Signature` (HMAC-SHA256 del body raw) e `Idempotency-Key`.
2. La API valida la firma (timing-safe). Si es inválida, responde `401`.
3. La API intenta insertar el evento en PostgreSQL.
   - Si la `Idempotency-Key` ya existe, responde `200` indicando duplicado (no se encola).
   - Si es nuevo, crea el evento en estado `PENDING`, encola un job en BullMQ y responde `202`.
4. El worker toma el job, marca `PROCESSING` (incrementa `attempts`), ejecuta la lógica de negocio.
5. Si el procesamiento falla:
   - se marca `FAILED` y BullMQ reintenta con backoff exponencial;
   - al agotar reintentos, se marca `DLQ` y se persiste `last_error`.
6. Si completa, se marca `COMPLETED` con `processed_at`.

## Modelo de datos

Tabla `webhook_events` (se crea automáticamente al iniciar):

| Campo | Descripción |
|---|---|
| `id` (TEXT, PK) | Identificador del evento |
| `idempotency_key` (TEXT, UNIQUE) | Clave de idempotencia (fuente de verdad) |
| `event_type` | Tipo de evento (ej. `order.created`) |
| `payload` (JSONB) | Payload recibido |
| `signature_valid` | Resultado de validación de firma |
| `status` | `PENDING` / `PROCESSING` / `COMPLETED` / `FAILED` / `DLQ` |
| `attempts` | Número de intentos de procesamiento |
| `last_error` | Último error (si aplica) |
| `trace_id` | Correlación de logs |
| `created_at` / `updated_at` / `processed_at` | Timestamps |

## API

### `POST /webhooks/events`

**Headers:**
- `X-Signature`: HMAC-SHA256 en hex del body raw con `WEBHOOK_SECRET` (también acepta `sha256=<hex>`)
- `Idempotency-Key`: clave única (obligatoria)
- `X-Trace-Id`: opcional, para correlación

**Body:**
```json
{
  "eventId": "evt-123",
  "type": "order.created",
  "data": { "orderId": "ORD-1" },
  "simulate": "fail_once"
}
```

- `eventId` opcional (se genera si falta).
- `simulate` opcional (solo demo): `fail_once` fuerza un fallo transitorio y luego éxito; `always_fail` agota reintentos y termina en `DLQ`.

**Respuestas:** `202` aceptado, `200` duplicado idempotente, `401` firma inválida/ausente, `400` payload inválido.

### `GET /admin/events`

Filtros: `status`, `eventType`, `limit` (1-200, default 50), `offset`.

```bash
curl "http://localhost:3000/admin/events?status=COMPLETED&limit=10"
```

### `GET /admin/events/:id`

Detalle de un evento.

### `GET /health`

Healthcheck del servicio.

## Ejecución con Docker Compose

1. Crear archivo de entorno:
   ```bash
   cp .env.example .env
   ```
2. Levantar servicios:
   ```bash
   docker compose up --build -d
   ```
3. Verificar salud:
   ```bash
   curl http://localhost:3000/health
   ```

Servicios: `api` (puerto 3000), `worker`, `postgres` (5432), `redis` (6379).

## Prueba end-to-end (Docker)

Con los contenedores arriba, ejecutar el script que envía los 4 casos requeridos (válido, duplicado, firma inválida y reintento):

```bash
npm install
npm run send:test
```

Variables opcionales: `BASE_URL` (default `http://localhost:3000`), `WEBHOOK_SECRET`.

### Resultado de prueba real (Docker)

Ejecución realizada contra el stack en Docker (`docker compose up --build -d`) usando `npm run send:test`:

- **1) Evento válido** (`Idempotency-Key` nueva, firma válida) -> `HTTP 202`, evento aceptado (`PENDING`).
- **2) Evento duplicado** (misma `Idempotency-Key`) -> `HTTP 200`, `duplicate: true`, no se reprocesa.
- **3) Firma inválida** -> `HTTP 401`, `Invalid signature`.
- **4) Reintento** (`simulate: "fail_once"`) -> `HTTP 202`; el worker falla el primer intento y reintenta, quedando finalmente en `COMPLETED` con `attempts: 2`.

Consulta posterior a `GET /admin/events` mostró los eventos persistidos con estados/attempts coherentes (el evento de reintento en `COMPLETED`, `attempts=2`, sin `last_error`).

## Ejecución local (sin Docker)

```bash
npm install
# configurar .env apuntando a Postgres/Redis locales
npm run dev      # API
npm run worker   # worker (otra terminal)
```

## Configuración (.env)

Ver `.env.example`. Variables clave:

- `WEBHOOK_SECRET` — secreto HMAC
- `DATABASE_URL` — conexión PostgreSQL
- `REDIS_URL` — conexión Redis
- `QUEUE_ATTEMPTS` / `QUEUE_BACKOFF_DELAY_MS` — reintentos y backoff exponencial
- `WORKER_CONCURRENCY` — concurrencia del worker

## Estructura del proyecto

```text
src/
  app.ts                 # App Express (raw body + middlewares + rutas)
  index.ts               # Arranque API
  worker.ts              # Worker BullMQ
  config.ts              # Configuración por env
  db.ts                  # Pool PG + init schema
  queue.ts               # Conexión Redis + Queue
  logger.ts              # Logger JSON (pino)
  types.ts               # Tipos compartidos
  middleware/
    signature.ts         # Validación HMAC-SHA256
    trace.ts             # traceId
  routes/
    webhooks.ts          # POST /webhooks/events
    admin.ts             # GET /admin/events
  services/
    eventService.ts      # Idempotencia + persistencia de estados
    processor.ts         # Procesamiento simulado (demo retries)
scripts/
  send_test_events.ts    # Script de pruebas
Dockerfile
docker-compose.yml
.env.example
```

## Notas de diseño

- **Idempotencia en DB (fuente de verdad):** la restricción `UNIQUE` sobre `idempotency_key` evita duplicados incluso ante concurrencia o reinicios.
- **Firma sobre raw body:** se verifica el HMAC sobre los bytes exactos recibidos.
- **At-least-once delivery:** BullMQ puede reintentar; la lógica de negocio debe ser idempotente (el demo lo simula).
- **DLQ lógico:** al agotar reintentos el evento queda en `DLQ` con el error persistido para inspección.
- **Observabilidad:** logs JSON estructurados con `eventId`/`traceId` para correlación extremo a extremo.
