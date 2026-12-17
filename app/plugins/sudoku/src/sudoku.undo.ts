// Undo/redo for a player's own actions. An action knows how to reverse and
// repeat itself and says whether it could (a shared digit someone else changed
// or locked meanwhile cannot be undone); impossible actions are skipped.

export interface UndoAction {
  undo(): boolean;
  redo(): boolean;
}

const LIMIT = 500;

export class UndoStack {
  private done: UndoAction[] = [];
  private undone: UndoAction[] = [];

  /** Records a new action; whatever could have been redone is gone. */
  push(action: UndoAction): void {
    this.done.push(action);
    if (this.done.length > LIMIT) this.done.shift();
    this.undone.length = 0;
  }

  undo(): boolean {
    for (let action = this.done.pop(); action; action = this.done.pop()) {
      if (action.undo()) {
        this.undone.push(action);
        return true;
      }
    }
    return false;
  }

  redo(): boolean {
    for (let action = this.undone.pop(); action; action = this.undone.pop()) {
      if (action.redo()) {
        this.done.push(action);
        return true;
      }
    }
    return false;
  }

  get canUndo(): boolean {
    return this.done.length > 0;
  }

  get canRedo(): boolean {
    return this.undone.length > 0;
  }

  clear(): void {
    this.done.length = 0;
    this.undone.length = 0;
  }
}
