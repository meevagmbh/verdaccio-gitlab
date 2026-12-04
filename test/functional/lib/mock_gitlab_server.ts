import express from 'express';
import bodyParser from 'body-parser';
import chalk from 'chalk';

import { GITLAB_DATA, CREDENTIALS } from '../config.functional';
import { GITLAB, HTTP_STATUS } from '../../lib/constants';

// GitLab's own defaults for list endpoints.
const DEFAULT_PER_PAGE = 20;
const MAX_PER_PAGE = 100;

type Membership = { id: number; access_level: number; parent_id?: number | null };

// GitLab does not return the user's role in these lists.
function withoutRole({ access_level: _role, ...entry }: Membership) {
  return entry;
}

// A GitLab double for the three endpoints the plugin calls. The list
// endpoints behave like GitLab's: they honour min_access_level and
// top_level_only, and page with per_page and page, announcing further pages
// in the Link and X-Next-Page headers. Projects also page by keyset, as on
// GitLab only with order_by=id. A double that returned every entry at once
// would let role and paging regressions pass the functional tests.
export default class GitlabServer {
  private app: any;
  private server: any;
  private expectedToken: string;

  public constructor() {
    this.app = express();
    this.expectedToken = CREDENTIALS.password;
  }

  public start(port: number): Promise<any> {
    return new Promise((resolve, reject) => {
      this.app.use(bodyParser.json());
      this.app.use(
        bodyParser.urlencoded({
          extended: true,
        })
      );

      this.app.get('/api/v4/user', (req, res) => {
        this._checkAuthentication(req, res, () => {
          res.send(GITLAB_DATA.testUser);
        });
      });

      this.app.get('/api/v4/groups', (req, res) => {
        this._checkAuthentication(req, res, () => {
          const topLevelOnly = req.query.top_level_only === 'true';
          const groups = GITLAB_DATA.testUserGroups.filter((group) => !topLevelOnly || group.parent_id === null);
          this._sendPage(req, res, groups);
        });
      });

      this.app.get('/api/v4/projects', (req, res) => {
        this._checkAuthentication(req, res, () => {
          if (req.query.pagination === 'keyset') {
            this._sendKeysetPage(req, res, GITLAB_DATA.testUserProjects);
          } else {
            this._sendPage(req, res, GITLAB_DATA.testUserProjects);
          }
        });
      });

      // Express 5 passes listen errors (such as EADDRINUSE) to this callback
      // instead of throwing them.
      this.server = this.app.listen(port, (error) => {
        if (error) {
          reject(error);
          return;
        }
        console.log(chalk.blue(`gitlab mock listening on port: ${this.server.address().port}`));
        resolve(this);
      });
      console.log(chalk.blue(`Running gitlab mock server via express`));
    });
  }

  // Sends one page of the entries the user reaches with at least
  // min_access_level, without the role field GitLab does not return.
  private _sendPage(req: any, res: any, entries: Membership[]) {
    const perPage = Math.min(Number(req.query.per_page) || DEFAULT_PER_PAGE, MAX_PER_PAGE);
    const page = Math.max(Number(req.query.page) || 1, 1);

    const reachable = this._reachable(req, entries);
    const pageEntries = reachable.slice((page - 1) * perPage, page * perPage).map(withoutRole);

    if (page * perPage < reachable.length) {
      const next = new URL(`${req.protocol}://${req.get('host')}${req.originalUrl}`);
      next.searchParams.set('page', String(page + 1));
      res.set('Link', `<${next.toString()}>; rel="next"`);
      res.set('X-Next-Page', String(page + 1));
    }
    res.set('X-Page', String(page));
    res.set('X-Per-Page', String(perPage));
    res.set('X-Total', String(reachable.length));
    res.send(pageEntries);
  }

  // Sends the entries after id_after, ordered by id, and links the next page
  // by the last id sent. Keyset pages carry no X-Page or X-Total headers.
  private _sendKeysetPage(req: any, res: any, entries: Membership[]) {
    if (req.query.order_by !== 'id' || !['asc', 'desc'].includes(req.query.sort)) {
      res.status(HTTP_STATUS.BAD_REQUEST).send({ error: 'order_by=id and sort are required for keyset pagination' });
      return;
    }
    const perPage = Math.min(Number(req.query.per_page) || DEFAULT_PER_PAGE, MAX_PER_PAGE);
    const ascending = req.query.sort === 'asc';
    const idAfter = req.query.id_after === undefined ? undefined : Number(req.query.id_after);

    const ordered = this._reachable(req, entries).sort((a, b) => (ascending ? a.id - b.id : b.id - a.id));
    const remaining = idAfter === undefined ? ordered : ordered.filter((entry) => (ascending ? entry.id > idAfter : entry.id < idAfter));
    const pageEntries = remaining.slice(0, perPage);

    if (remaining.length > perPage) {
      const next = new URL(`${req.protocol}://${req.get('host')}${req.originalUrl}`);
      next.searchParams.set('id_after', String(pageEntries[pageEntries.length - 1].id));
      res.set('Link', `<${next.toString()}>; rel="next"`);
    }
    res.set('X-Per-Page', String(perPage));
    res.send(pageEntries.map(withoutRole));
  }

  private _reachable(req: any, entries: Membership[]): Membership[] {
    const minAccessLevel = Number(req.query.min_access_level || 0);
    return entries.filter((entry) => entry.access_level >= minAccessLevel);
  }

  private _checkAuthentication(req: any, res: any, cb: any) {
    if (req.get('private-token') === this.expectedToken) {
      cb();
    } else {
      res.status(HTTP_STATUS.UNAUTHORIZED).send(GITLAB.UNAUTHENTICATED);
    }
  }
}
