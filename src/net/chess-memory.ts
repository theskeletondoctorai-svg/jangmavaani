export interface ChessStatsMemory {
  wins: number;
  losses: number;
  draws: number;
  gamesPlayed: number;
  lastPlayedAt: number;
  recentGames?: string[];
}

const CHESS_STATS_KEY = "jv.chess.stats.v1";

export function loadChessStats(): ChessStatsMemory {
  try {
    const raw = JSON.parse(
      localStorage.getItem(CHESS_STATS_KEY) ?? "null",
    ) as Partial<ChessStatsMemory> | null;
    if (raw && typeof raw === "object") {
      return {
        wins:
          typeof raw.wins === "number" && raw.wins >= 0
            ? Math.floor(raw.wins)
            : 0,
        losses:
          typeof raw.losses === "number" && raw.losses >= 0
            ? Math.floor(raw.losses)
            : 0,
        draws:
          typeof raw.draws === "number" && raw.draws >= 0
            ? Math.floor(raw.draws)
            : 0,
        gamesPlayed:
          typeof raw.gamesPlayed === "number" && raw.gamesPlayed >= 0
            ? Math.floor(raw.gamesPlayed)
            : 0,
        recentGames: Array.isArray(raw.recentGames)
          ? raw.recentGames.filter((v) => typeof v === "string").slice(-5)
          : [],
        lastPlayedAt:
          typeof raw.lastPlayedAt === "number" && raw.lastPlayedAt >= 0
            ? Math.floor(raw.lastPlayedAt)
            : 0,
      };
    }
  } catch {
    // Ignore storage error
  }
  return { wins: 0, losses: 0, draws: 0, gamesPlayed: 0, lastPlayedAt: 0 };
}

export function saveChessStats(stats: ChessStatsMemory): void {
  try {
    localStorage.setItem(CHESS_STATS_KEY, JSON.stringify(stats));
  } catch {
    // Ignore
  }
  document.dispatchEvent(
    new CustomEvent("jv:memory-dirty", {
      detail: { section: "chess", data: stats },
    }),
  );
}
