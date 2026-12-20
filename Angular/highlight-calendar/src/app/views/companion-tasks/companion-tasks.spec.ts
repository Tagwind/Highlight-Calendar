import { Component, input, model, output, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TaskFormDialog } from '../../complex/task-form-dialog/task-form-dialog';
import { TaskSummary } from '../../models';
import { AppSettingsService, IconService, ProfileService, TaskService } from '../../services';
import { CompanionTasks } from './companion-tasks';

/** Stands in for the task form, which loads from the server. */
@Component({ selector: 'hl-task-form-dialog', template: '' })
class FakeTaskForm {
  readonly open = model(false);
  readonly taskId = input<number | null>(null);
  readonly saved = output<void>();
}

const task = (over: Partial<TaskSummary>): TaskSummary => ({
  id: 1,
  profile_id: null,
  list: 'profile',
  title: 'Task',
  emoji: null,
  kind: 'chore',
  bucket: null,
  season: null,
  stars: 0,
  start_date: '2000-01-01',
  start_time: null,
  recurrence: null,
  finished: false,
  ...over,
});

describe('CompanionTasks', () => {
  let fixture: ComponentFixture<CompanionTasks>;
  let listed: TaskSummary[];
  let loads: number;

  const el = () => fixture.nativeElement as HTMLElement;
  const form = () =>
    fixture.debugElement.query((d) => d.componentInstance instanceof FakeTaskForm).componentInstance as FakeTaskForm;
  const settle = async () => {
    await fixture.whenStable();
    fixture.detectChanges();
  };

  beforeEach(async () => {
    loads = 0;
    listed = [
      task({
        id: 1,
        profile_id: 7,
        title: 'Brush teeth',
        kind: 'routine',
        bucket: 'morning',
        stars: 2,
        recurrence: { freq: 'daily', interval: 1, ends: { type: 'never' } },
      }),
      task({ id: 2, list: 'grabs', title: 'Take out trash' }),
      task({ id: 3, list: 'honey_do', title: 'Clean gutters', season: 'fall' }),
      task({ id: 4, profile_id: 7, title: 'Dentist', finished: true }),
    ];
    await TestBed.configureTestingModule({
      providers: [
        { provide: IconService, useValue: { icons: signal({}) } },
        {
          provide: TaskService,
          useValue: {
            list: async () => {
              loads++;
              return listed;
            },
          },
        },
        {
          provide: ProfileService,
          useValue: { profiles: { value: signal([{ id: 7, name: 'Emma', color: '#123456', icon: null }]) } },
        },
        {
          provide: AppSettingsService,
          useValue: { upForGrabsName: () => 'Up for grabs', honeyDoName: () => 'Honey do', timeFormat: () => '12' },
        },
      ],
      imports: [CompanionTasks],
    })
      .overrideComponent(CompanionTasks, { remove: { imports: [TaskFormDialog] }, add: { imports: [FakeTaskForm] } })
      .compileComponents();
    fixture = TestBed.createComponent(CompanionTasks);
    await settle();
  });

  it('lists every task under whose list it is on, with when it comes up', () => {
    const titles = [...el().querySelectorAll('.group__title')].map((h) => h.textContent!.replace(/\s+/g, ' ').trim());
    expect(titles).toEqual(['E Emma 1', '🙋 Up for grabs 1', '🍯 Honey do 1', 'Finished one-offs 1']);
    expect(el().textContent).toContain('Morning · Every day');
    expect(el().textContent).toContain('Every fall');
    // Finished ones stay folded away until asked for
    expect(el().textContent).not.toContain('Dentist');
  });

  it('opens a tapped task in the form, and reads the list again once it is saved', async () => {
    const row = [...el().querySelectorAll<HTMLButtonElement>('.task')].find((b) =>
      b.textContent!.includes('Take out trash'),
    )!;
    row.click();
    await settle();
    expect(form().open()).toBe(true);
    expect(form().taskId()).toBe(2);

    form().saved.emit();
    await settle();
    expect(loads).toBe(2);
  });

  it('adds a new task from the + button', async () => {
    el().querySelector<HTMLButtonElement>('hl-fab button')!.click();
    await settle();
    expect(form().open()).toBe(true);
    expect(form().taskId()).toBeNull();
  });
});
