import { render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { MemoryRouter, Route, Switch, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import SignedInRedirect from './SignedInRedirect';
import { savePostSignInRedirect } from './postSignInRedirect';

const Where = () => {
  const { pathname, search } = useLocation();
  return <div data-testid='where'>{pathname + search}</div>;
};

const renderAt = (url: string) =>
  render(
    <StrictMode>
      <MemoryRouter initialEntries={[url]}>
        <Switch>
          <Route path='/signin' exact render={() => <SignedInRedirect key='/' to='/' />} />
          <Route
            path='/'
            exact
            render={() => <SignedInRedirect key='/spending' to='/spending' />}
          />
          <Route path='/spending' exact>
            <Where />
          </Route>
          <Route path='/connect/authorize' exact>
            <Where />
          </Route>
        </Switch>
      </MemoryRouter>
    </StrictMode>,
  );

describe('SignedInRedirect', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  it('lands on the saved approval path after sign-in, then clears it', () => {
    savePostSignInRedirect('/connect/authorize?request=abc');

    renderAt('/signin');

    expect(screen.getByTestId('where')).toHaveTextContent('/connect/authorize?request=abc');
    expect(sessionStorage.getItem('postSignInRedirect')).toBeNull();
  });

  it('follows the chained defaults when nothing is saved', () => {
    renderAt('/signin');

    expect(screen.getByTestId('where')).toHaveTextContent('/spending');
  });
});
