"""#1901: the Overview and the Datasets list give one number of variables for one project.

The Overview's `total_variables` left out demographic and Skip columns while the Datasets
list's `column_count` (and both dataset views) counted every column — 27 beside 28 on the
bundled example. The fixture holds one of each excluded kind, so the two definitions disagree
on it (a fixture of plain columns could not tell them apart).
"""
import asyncio

from app.models.dataset import ColumnType, Dataset, DatasetColumn
from app.models.project import Project
from app.models.user import User
from app.routers.dataset import list_datasets
from app.routers.projects import get_project_summary


def test_the_overview_counts_what_the_datasets_list_counts(db_session):
    db = db_session
    p = Project(name="P", user_id=1)
    db.add(p)
    db.flush()
    kinds = {
        "a": [ColumnType.ORDINAL, ColumnType.DEMOGRAPHIC, ColumnType.OPEN_TEXT],
        "b": [ColumnType.SKIP, ColumnType.NUMERIC],
    }
    for name, types in kinds.items():
        ds = Dataset(project_id=p.id, name=name)
        db.add(ds)
        db.flush()
        for i, t in enumerate(types, start=1):
            db.add(DatasetColumn(dataset_id=ds.id, column_name=f"{name}{i}", column_text=f"{name}{i}",
                                 column_type=t, sequence_order=i))
    db.commit()
    user = db.query(User).filter(User.id == 1).one()

    summary = get_project_summary(p.id, user=user, db=db)
    listed = asyncio.run(list_datasets(p.id, user=user, db=db))

    assert sum(d.column_count for d in listed.datasets) == 5
    assert summary.total_variables == 5
