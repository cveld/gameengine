import { app, HttpRequest, HttpResponseInit, InvocationContext } from '@azure/functions';
import { TableClient } from '@azure/data-tables';
import { DefaultAzureCredential } from '@azure/identity';
import { improves, isCategory, isPlayerId, isPuzzleId, parsePlayers, PUZZLES_PER_SET, rank, score, validate, type Stored } from '../racetimes-logic';

// The best time of every player for every puzzle of the Sudoku races (see app/plugins/sudoku/README.md).
// Table: PartitionKey = puzzle ("9-easy-03"), RowKey = player id. A player has one row per puzzle: their best.
const tableName = process.env.SUDOKU_TIMES_TABLE_NAME ?? 'SudokuRaceTimes';
const accountName = process.env.HIGH_SCORES_STORAGE_ACCOUNT;
const allowedOrigin = process.env.HIGH_SCORES_ALLOWED_ORIGIN;
const BOARD_SIZE = 20;
const MAX_ROWS = 5000;

interface TimeEntity extends Stored {
    partitionKey: string;
    rowKey: string;
    playedAt: string;
}

let table: TableClient | undefined;
async function getTable(): Promise<TableClient> {
    if (!accountName) throw new Error('HIGH_SCORES_STORAGE_ACCOUNT is not configured.');
    if (!table) {
        const client = new TableClient(`https://${accountName}.table.core.windows.net`, tableName, new DefaultAzureCredential());
        // Fine when it exists already.
        await client.createTable().catch(() => undefined);
        table = client;
    }
    return table;
}

function corsHeaders(request: HttpRequest): Record<string, string> {
    const origin = request.headers.get('origin');
    if (!allowedOrigin || !origin || origin !== allowedOrigin) return {};
    return {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Vary': 'Origin',
    };
}

const json = (status: number, body: unknown, headers: Record<string, string>): HttpResponseInit => ({ status, jsonBody: body, headers });

// A little protection against somebody hammering the endpoint: per client address and instance.
const recent = new Map<string, number[]>();
function tooMany(request: HttpRequest): boolean {
    const who = (request.headers.get('x-forwarded-for') ?? 'unknown').split(',')[0].trim();
    const now = Date.now();
    const hits = (recent.get(who) ?? []).filter(t => now - t < 60_000);
    hits.push(now);
    recent.set(who, hits);
    if (recent.size > 5000) recent.clear();
    return hits.length > 60;
}

async function partition(client: TableClient, puzzle: string): Promise<TimeEntity[]> {
    const rows: TimeEntity[] = [];
    for await (const e of client.listEntities<TimeEntity>({ queryOptions: { filter: `PartitionKey eq '${puzzle}'` } })) {
        rows.push(e as TimeEntity);
        if (rows.length >= MAX_ROWS) break;
    }
    return rows;
}

const view = (e: Stored, mine: boolean) => ({ name: e.name, ms: e.ms, mistakes: e.mistakes, score: e.score, ...(mine ? { mine: true } : {}) });

async function board(client: TableClient, puzzle: string, player?: string, players?: string[]) {
    const rows = rank(await partition(client, puzzle));
    const place = player ? rows.findIndex(r => r.playerId === player) : -1;
    // The same ranking among the players of a room only.
    const members = players ? rows.filter(r => players.includes(r.playerId)) : undefined;
    const roomPlace = members && player ? members.findIndex(r => r.playerId === player) : -1;
    return {
        ...(members ? { room: { count: members.length, rows: members.slice(0, BOARD_SIZE).map(r => view(r, r.playerId === player)), ...(roomPlace >= 0 ? { rank: roomPlace + 1 } : {}) } } : {}),
        puzzle,
        count: rows.length,
        rows: rows.slice(0, BOARD_SIZE).map(r => view(r, r.playerId === player)),
        ...(place >= 0 ? { rank: place + 1, own: view(rows[place], true) } : {}),
    };
}

export async function racetimes(request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {
    const headers = corsHeaders(request);
    if (request.method === 'OPTIONS') return { status: 204, headers };
    if (tooMany(request)) return json(429, { error: 'Too many requests.' }, headers);

    try {
        const client = await getTable();
        if (request.method === 'GET') {
            const puzzle = request.query.get('puzzle');
            const category = request.query.get('category');
            const player = request.query.get('player') ?? undefined;
            if (player !== undefined && !isPlayerId(player)) return json(400, { error: 'Invalid player.' }, headers);
            if (isPuzzleId(puzzle)) return json(200, await board(client, puzzle, player, parsePlayers(request.query.get('players'))), headers);
            if (isCategory(category)) {
                // The best time and the number of players of every puzzle in the set, and our own times.
                const numbers = await Promise.all(Array.from({ length: PUZZLES_PER_SET }, async (_, i) => {
                    const id = `${category}-${String(i + 1).padStart(2, '0')}`;
                    const rows = rank(await partition(client, id));
                    const own = player ? rows.find(r => r.playerId === player) : undefined;
                    return { number: i + 1, count: rows.length, ...(rows[0] ? { best: view(rows[0], rows[0].playerId === player) } : {}), ...(own ? { own: view(own, true) } : {}) };
                }));
                return json(200, { category, numbers }, headers);
            }
            return json(400, { error: 'Give a puzzle or a category.' }, headers);
        }

        const checked = validate(await request.json().catch(() => undefined));
        if ('error' in checked) return json(400, { error: checked.error }, headers);
        const r = checked.result;
        const stored = await client.getEntity<TimeEntity>(r.puzzle, r.playerId).catch(() => undefined);
        const better = improves(r, stored);
        if (better) {
            await client.upsertEntity<TimeEntity>({
                partitionKey: r.puzzle,
                rowKey: r.playerId,
                playerId: r.playerId,
                name: r.name,
                ms: r.ms,
                mistakes: r.mistakes,
                score: score(r.ms, r.mistakes),
                playedAt: new Date().toISOString(),
            }, 'Replace');
        } else if (stored && stored.name !== r.name) {
            // A slower attempt keeps the old time, but a changed name is kept.
            await client.updateEntity({ partitionKey: r.puzzle, rowKey: r.playerId, name: r.name }, 'Merge');
        }
        return json(better ? 201 : 200, { improved: better, ...(await board(client, r.puzzle, r.playerId)) }, headers);
    } catch (error) {
        context.error('Race time request failed.', error);
        return json(500, { error: 'The race times are temporarily unavailable.' }, headers);
    }
}

app.http('racetimes', {
    methods: ['GET', 'POST', 'OPTIONS'],
    authLevel: 'anonymous',
    route: 'racetimes',
    handler: racetimes,
});
