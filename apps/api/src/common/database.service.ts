import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager, EntityTarget, ObjectLiteral, Repository } from 'typeorm';

// Lazy repository access: the DataSource connects on first use, so the API boots
// in dev even without a running database.
@Injectable()
export class DatabaseService {
  private manager?: EntityManager;
  constructor(private readonly dataSource: DataSource) {}

  /** Explicit transaction-bound facade. Never changes the injected singleton. */
  scoped(manager: EntityManager): DatabaseService {
    if (!manager.queryRunner?.isTransactionActive) {
      throw new Error('A live transaction is required for a scoped database');
    }
    const scoped = new DatabaseService(this.dataSource);
    scoped.manager = manager;
    return scoped;
  }

  async repo<T extends ObjectLiteral>(target: EntityTarget<T>): Promise<Repository<T>> {
    if (this.manager) return this.manager.getRepository(target);
    await this.ensureInitialized();
    return this.dataSource.getRepository(target);
  }

  async transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    if (this.manager) return work(this.manager);
    await this.ensureInitialized();
    return this.dataSource.transaction(work);
  }

  private async ensureInitialized(): Promise<void> {
    if (!this.dataSource.isInitialized) {
      await this.dataSource.initialize();
    }
  }
}
