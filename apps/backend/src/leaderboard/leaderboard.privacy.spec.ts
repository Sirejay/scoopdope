import { LeaderboardService } from './leaderboard.service';

describe('LeaderboardService – privacy enforcement', () => {
  const makeUser = (id: string, optOut: boolean, stellarPublicKey?: string) => ({
    id,
    email: `${id}@test.com`,
    username: id,
    stellarPublicKey: stellarPublicKey ?? null,
    leaderboardOptOut: optOut,
    deletedAt: null,
    currentStreak: 0,
    longestStreak: 0,
    lastActivityAt: null,
  });

  const buildService = (users: ReturnType<typeof makeUser>[]) => {
    const userRepo = {
      find: jest.fn(async ({ where }: { where?: Record<string, unknown> } = {}) => {
        let result = users;
        if (where?.leaderboardOptOut !== undefined) {
          result = result.filter((u) => u.leaderboardOptOut === where.leaderboardOptOut);
        }
        return result;
      }),
      findOne: jest.fn(async ({ where }: { where: { id?: string } }) =>
        users.find((u) => u.id === where.id) ?? null,
      ),
      update: jest.fn().mockResolvedValue(undefined),
      createQueryBuilder: jest.fn().mockReturnValue({
        leftJoin: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        addSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        groupBy: jest.fn().mockReturnThis(),
        getRawMany: jest.fn().mockResolvedValue([]),
        orderBy: jest.fn().mockReturnThis(),
        addOrderBy: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue([]),
      }),
    };

    const stellarService = {
      getTokenBalance: jest.fn(async () => '100'),
    };

    const cacheManager = {
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue(undefined),
      del: jest.fn().mockResolvedValue(undefined),
    };

    const metricsService = {
      incrementCacheHit: jest.fn(),
      incrementCacheMiss: jest.fn(),
    };

    return new LeaderboardService(
      userRepo as any,
      {} as any, // enrollmentRepo
      {} as any, // progressRepo
      stellarService as any,
      cacheManager as any,
      metricsService as any,
    );
  };

  it('excludes opted-out users from getTopUsers', async () => {
    const users = [
      makeUser('private-user', true, 'GPRIVATE'),
      makeUser('public-user', false, 'GPUBLIC'),
    ];
    const service = buildService(users);

    const result = await service.getTopUsers();

    const ids = result.map((e) => e.userId);
    expect(ids).not.toContain('private-user');
    expect(ids).toContain('public-user');
  });

  it('includes opted-out user when they query their own rank via getMyRank', async () => {
    const users = [makeUser('private-user', true)];
    const service = buildService(users);

    // getDailyLeaderboard is called internally; mock it since calculateRankings needs DB
    jest.spyOn(service, 'getDailyLeaderboard').mockResolvedValue({
      metric: 'completion_rate',
      rankings: [],
      currentUser: { rank: 5, value: 80 },
      updatedAt: new Date().toISOString(),
    });

    const result = await service.getMyRank('private-user');

    expect(result.optOut).toBe(true);
    // The user's own rank is returned even when opted out
    expect(result.rankings[0].rank).toBe(5);
  });
});
