import { ForbiddenException, UnprocessableEntityException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { EnrollmentsService } from './enrollments.service';
import { Enrollment } from './enrollment.entity';
import { Course, CourseStatus } from '../courses/course.entity';
import { PrerequisitesService } from '../courses/prerequisites.service';
import { CoursesService } from '../courses/courses.service';
import { CourseVersioningService } from '../courses/course-versioning.service';
import { MetricsService } from '../metrics/metrics.service';
import { ReferralsService } from '../referrals/referrals.service';

// The service imports Notification from a path that may not exist in this codebase version;
// resolve the token defensively so the test module compiles regardless.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const NotificationEntity: { new (): object } =
  (() => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      return require('../notifications/entities/notification.entity').Notification;
    } catch {
      return class NotificationFallback {};
    }
  })() ?? class NotificationFallback2 {};

function makeRepo<T>() {
  const rows: T[] = [];
  return {
    rows,
    create: (d: Partial<T>) => ({ ...d }) as T,
    save: jest.fn(async (e: T) => {
      rows.push(e);
      return e;
    }),
    findOne: jest.fn(async () => null),
    find: jest.fn(async () => []),
    count: jest.fn(async () => 0),
    remove: jest.fn(async (e: T) => e),
    delete: jest.fn(async () => undefined),
  };
}

describe('Enrollment prerequisites integration', () => {
  const userId = 'student-1';
  const courseId = 'advanced-course';
  const prereqCourseId = 'intro-course';

  let service: EnrollmentsService;
  let prereqService: { enforcePrerequisites: jest.Mock };
  let enrollmentRepo: ReturnType<typeof makeRepo<Enrollment>>;
  let dataSource: { transaction: jest.Mock; manager: ReturnType<typeof makeRepo> };

  beforeEach(async () => {
    enrollmentRepo = makeRepo<Enrollment>();
    prereqService = { enforcePrerequisites: jest.fn().mockResolvedValue(undefined) };

    const managerRepo = makeRepo();
    dataSource = {
      transaction: jest.fn(async (cb: (m: unknown) => Promise<unknown>) => cb(managerRepo)),
      manager: managerRepo,
    };

    const module = await Test.createTestingModule({
      providers: [
        EnrollmentsService,
        {
          provide: getRepositoryToken(Enrollment),
          useValue: enrollmentRepo,
        },
        {
          provide: getRepositoryToken(NotificationEntity),
          useValue: makeRepo(),
        },
        {
          provide: CoursesService,
          useValue: {
            findOne: jest.fn().mockResolvedValue({
              id: courseId,
              title: 'Advanced Stellar',
              status: CourseStatus.PUBLISHED,
              version: 1,
            }),
          },
        },
        {
          provide: CourseVersioningService,
          useValue: {},
        },
        {
          provide: PrerequisitesService,
          useValue: prereqService,
        },
        {
          provide: EventEmitter2,
          useValue: { emit: jest.fn() },
        },
        {
          provide: MetricsService,
          useValue: {
            incrementEnrollment: jest.fn(),
            incrementCourseCompleted: jest.fn(),
          },
        },
        {
          provide: ReferralsService,
          useValue: {
            rewardReferrerOnFirstPurchase: jest.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: DataSource,
          useValue: dataSource,
        },
      ],
    }).compile();

    service = module.get(EnrollmentsService);
  });

  afterEach(() => jest.clearAllMocks());

  it('throws ForbiddenException (403) when prerequisites are not met', async () => {
    prereqService.enforcePrerequisites.mockRejectedValueOnce(
      new UnprocessableEntityException({
        message: 'Prerequisites not completed',
        missingPrerequisites: [
          { courseId: prereqCourseId, title: 'Intro to Stellar' },
        ],
      }),
    );

    const error = await service.enroll(userId, courseId).catch((e) => e);

    expect(error).toBeInstanceOf(ForbiddenException);
    expect(error.getStatus()).toBe(403);
    const body = error.getResponse() as Record<string, unknown>;
    expect(body).toMatchObject({
      message: 'Prerequisites not met',
      unmetCourses: [{ id: prereqCourseId, title: 'Intro to Stellar' }],
    });
    expect(enrollmentRepo.rows).toHaveLength(0);
  });

  it('enrolls successfully when all prerequisites are met', async () => {
    prereqService.enforcePrerequisites.mockResolvedValueOnce(undefined);

    const enrollment = await service.enroll(userId, courseId);

    expect(enrollment).toMatchObject({ userId, courseId });
    expect(enrollmentRepo.rows).toHaveLength(1);
  });

  it('enrolls successfully after completing the prerequisite course', async () => {
    // First attempt: prerequisites not met.
    prereqService.enforcePrerequisites.mockRejectedValueOnce(
      new UnprocessableEntityException({
        message: 'Prerequisites not completed',
        missingPrerequisites: [{ courseId: prereqCourseId, title: 'Intro' }],
      }),
    );

    const firstAttempt = await service.enroll(userId, courseId).catch((e) => e);
    expect(firstAttempt).toBeInstanceOf(ForbiddenException);

    // Reset enrollment repo state so the second call doesn't see a duplicate.
    enrollmentRepo.rows.length = 0;
    enrollmentRepo.findOne.mockResolvedValueOnce(null);

    // Second attempt after completing prerequisite: succeeds.
    prereqService.enforcePrerequisites.mockResolvedValueOnce(undefined);
    const enrollment = await service.enroll(userId, courseId);
    expect(enrollment).toMatchObject({ userId, courseId });
  });
});
